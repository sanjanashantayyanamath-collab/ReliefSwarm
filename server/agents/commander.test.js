import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentEventBus } from './agentEventBus.js';
import { createCommanderAgent, prioritizePendingRequests } from './commander.js';
import { GeminiServiceError } from '../services/gemini.js';

const requestCandidates = [
  {
    request: {
      id: 'REQ_LOW',
      region_id: 'R2',
      items: [{ item: 'water_kits', qty: 1 }],
      urgency: 'low',
    },
    region_name: 'Varthur',
    population: 95000,
    available_supply: 1,
  },
  {
    request: {
      id: 'REQ_HIGH',
      region_id: 'R1',
      items: [{ item: 'water_kits', qty: 1 }],
      urgency: 'critical',
    },
    region_name: 'Bellandur',
    population: 120000,
    available_supply: 1,
  },
];

test('Commander uses Gemini priority order and reasons when available', async () => {
  const result = await prioritizePendingRequests(requestCandidates, async () => ({
    priorities: [
      { request_id: 'REQ_HIGH', reason: 'Critical need affects more people.' },
      { request_id: 'REQ_LOW', reason: 'This request has lower urgency.' },
    ],
  }));

  assert.equal(result.source, 'llm');
  assert.deepEqual(result.priorities.map((item) => item.request_id), ['REQ_HIGH', 'REQ_LOW']);
});

test('Commander falls back to deterministic urgency ranking when Gemini fails', async () => {
  const result = await prioritizePendingRequests(requestCandidates, async () => {
    throw new GeminiServiceError('Gemini unavailable.', 'GENERATION_FAILED');
  });

  assert.equal(result.source, 'fallback');
  assert.deepEqual(result.priorities.map((item) => item.request_id), ['REQ_HIGH', 'REQ_LOW']);
  assert.match(result.priorities[0].reason, /urgency/);
});

test('Commander queues a conflicting request and retries it when the vehicle is free', async () => {
  const sequence = [];
  const statusById = new Map(requestCandidates.map(({ request }) => [request.id, 'pending']));
  let vehicleAvailable = true;
  const supplyAgent = {
    async run(request) {
      sequence.push(`supply:${request.id}`);
      return {
        allocations: [{ supplier_id: 'S1', item: 'water_kits', qty: 1 }],
        shortfall: [],
      };
    },
  };
  const orderAgent = {
    async planShipments({ request }) {
      sequence.push(`plan:${request.id}`);
      if (!vehicleAvailable) {
        return {
          shipments: [],
          notes: ['No idle vehicle remains.'],
          blocked_by_resources: true,
        };
      }

      return {
        shipments: [{
          supplier_id: 'S1',
          vehicle_id: 'V1',
          items: [{ item: 'water_kits', qty: 1 }],
        }],
        notes: [],
        blocked_by_resources: false,
      };
    },
    async run({ request_id, supply_plan, shipments }) {
      sequence.push(`order:${request_id}`);
      const status = shipments.length > 0 ? 'dispatched' : 'planned';
      statusById.set(request_id, status);
      if (status === 'dispatched') {
        vehicleAvailable = false;
      }
      return {
        request_id,
        status,
        orders: [],
        supply_plan,
        notes: [],
      };
    },
  };
  const agent = createCommanderAgent({
    supplyAgent,
    routeAgent: {
      async run({ vehicle_id }) {
        sequence.push(`route:${vehicle_id}`);
        return {
          vehicle_id,
          from_supplier_id: 'S1',
          to_region_id: 'R1',
          distance_km: 1,
          eta_min: 5,
          geometry: [[77, 12], [77.01, 12.01]],
          avoided_zone_ids: [],
          safe: true,
          reasoning: 'Safe route.',
        };
      },
    },
    orderAgent,
    getPendingRequests: async () => requestCandidates.filter(({ request }) => (
      ['pending', 'planned'].includes(statusById.get(request.id))
    )),
    writeLog: async () => {},
    generate: async () => ({
      priorities: [
        { request_id: 'REQ_HIGH', reason: 'Critical request comes first.' },
        { request_id: 'REQ_LOW', reason: 'Lower urgency request is next.' },
      ],
    }),
  });

  const firstRun = await agent.run({ trigger: 'manual' });
  assert.deepEqual(firstRun.processed.map(({ request_id, status }) => [request_id, status]), [
    ['REQ_HIGH', 'dispatched'],
    ['REQ_LOW', 'planned'],
  ]);
  assert.deepEqual(sequence, [
    'supply:REQ_HIGH',
    'plan:REQ_HIGH',
    'route:V1',
    'order:REQ_HIGH',
    'supply:REQ_LOW',
    'plan:REQ_LOW',
    'order:REQ_LOW',
  ]);

  vehicleAvailable = true;
  const retry = await agent.run({ trigger: 'vehicle_available' });
  assert.deepEqual(retry.processed.map(({ request_id, status }) => [request_id, status]), [
    ['REQ_LOW', 'dispatched'],
  ]);
});

test('Commander drains active work and ignores dispatch triggers while reset is paused', async () => {
  const eventBus = createAgentEventBus();
  let releasePendingRequests;
  let pendingRequestReads = 0;
  const pendingRequests = new Promise((resolve) => {
    releasePendingRequests = resolve;
  });
  const agent = createCommanderAgent({
    eventBus,
    getPendingRequests: () => {
      pendingRequestReads += 1;
      return pendingRequests;
    },
    writeLog: async () => {},
  });
  agent.start();

  const activeRun = agent.run();
  await Promise.resolve();
  let resetPaused = false;
  const pause = agent.pauseForReset().then(() => { resetPaused = true; });
  await Promise.resolve();
  assert.equal(resetPaused, false);

  releasePendingRequests([]);
  await activeRun;
  await pause;
  assert.equal(resetPaused, true);

  await eventBus.emit('relief_request_created', {});
  const ignoredRun = await agent.run();
  assert.deepEqual(ignoredRun.processed, []);
  assert.equal(pendingRequestReads, 1);

  agent.resumeAfterReset();
  await eventBus.emit('relief_request_created', {});
  assert.equal(pendingRequestReads, 2);
  agent.stop();
});
