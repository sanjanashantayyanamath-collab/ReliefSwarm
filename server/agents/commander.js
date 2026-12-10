import { z } from 'zod';
import { agentEventBus } from './agentEventBus.js';
import {
  ReliefRequestSchema,
  RoutePlanSchema,
  SupplyPlanSchema,
} from './agentContracts.js';
import { writeAgentLog } from './agentLog.js';
import { orderCoordinatorAgent } from './orderCoordinatorAgent.js';
import { routePlannerAgent } from './routePlannerAgent.js';
import { supplyInventoryAgent } from './supplyInventoryAgent.js';
import { generateStructured } from '../services/gemini.js';
import { supabase } from '../supabase.js';

const PriorityResponseSchema = z.object({
  priorities: z.array(z.object({
    request_id: z.string(),
    reason: z.string().min(1).max(300),
  })),
});
const RequestCandidateSchema = z.object({
  request: ReliefRequestSchema,
  region_name: z.string(),
  population: z.number().nonnegative(),
  available_supply: z.number().nonnegative(),
});
const CommanderInputSchema = z.object({
  trigger: z.enum([
    'manual',
    'relief_request_created',
    'risk_zone_changed',
    'vehicle_available',
    'order_delivered',
  ]).default('manual'),
});
const CommanderOutputSchema = z.object({
  trigger: z.string(),
  queued: z.boolean(),
  processed: z.array(z.object({
    request_id: z.string(),
    status: z.enum(['planned', 'dispatched', 'failed']),
    priority_reason: z.string(),
  })),
  priorities: z.array(z.object({
    request_id: z.string(),
    reason: z.string(),
    source: z.enum(['llm', 'rules', 'fallback']),
  })),
});
const urgencyRank = { critical: 4, high: 3, medium: 2, low: 1 };

function fallbackPriority(candidates) {
  return candidates
    .slice()
    .sort((left, right) => (
      urgencyRank[right.request.urgency] - urgencyRank[left.request.urgency]
      || right.population - left.population
      || right.available_supply - left.available_supply
      || left.request.id.localeCompare(right.request.id)
    ))
    .map((candidate) => ({
      request_id: candidate.request.id,
      reason: `Prioritized by ${candidate.request.urgency} urgency, affected population, then available supply.`,
    }));
}

export async function prioritizePendingRequests(candidates, generate = generateStructured) {
  const parsedCandidates = candidates.map((candidate) => RequestCandidateSchema.parse(candidate));
  if (parsedCandidates.length === 0) {
    return { priorities: [], source: 'rules' };
  }
  if (parsedCandidates.length === 1) {
    return {
      priorities: [{
        request_id: parsedCandidates[0].request.id,
        reason: 'This is the only pending request.',
      }],
      source: 'rules',
    };
  }

  const requestIds = new Set(parsedCandidates.map(({ request }) => request.id));
  try {
    const result = PriorityResponseSchema.parse(await generate(
      `Prioritize every relief request from highest to lowest priority using urgency, `
        + `population affected, and available supply. Include every request exactly once. `
        + `Give each a single-sentence reason. Requests: ${JSON.stringify(parsedCandidates.map(
          ({ request, region_name, population, available_supply }) => ({
            request_id: request.id,
            region: region_name,
            urgency: request.urgency,
            population_affected: population,
            available_supply,
            items: request.items,
          }),
        ))}.`,
      PriorityResponseSchema,
    ));

    const orderedIds = result.priorities.map(({ request_id }) => request_id);
    if (orderedIds.length !== requestIds.size
      || new Set(orderedIds).size !== requestIds.size
      || orderedIds.some((id) => !requestIds.has(id))) {
      throw new Error('Gemini priority response did not contain every pending request exactly once.');
    }

    return { priorities: result.priorities, source: 'llm' };
  } catch {
    return {
      priorities: fallbackPriority(parsedCandidates),
      source: 'fallback',
    };
  }
}

async function loadPendingRequests(db) {
  const { data: requests, error: requestsError } = await db
    .from('relief_requests')
    .select('id,region_id,items,urgency,status,created_at')
    .in('status', ['pending', 'planned'])
    .order('created_at', { ascending: true });
  if (requestsError) {
    throw new Error(`Commander could not read pending requests: ${requestsError.message}`);
  }
  if (requests.length === 0) {
    return [];
  }

  const regionIds = [...new Set(requests.map((request) => request.region_id))];
  const [regionsResult, inventoryResult] = await Promise.all([
    db.from('regions').select('id,name,population').in('id', regionIds),
    db.from('inventory').select('item,qty'),
  ]);
  if (regionsResult.error) {
    throw new Error(`Commander could not read affected regions: ${regionsResult.error.message}`);
  }
  if (inventoryResult.error) {
    throw new Error(`Commander could not read available supply: ${inventoryResult.error.message}`);
  }

  const regionsById = new Map(regionsResult.data.map((region) => [region.id, region]));
  const stockByItem = new Map();
  for (const inventoryRow of inventoryResult.data) {
    stockByItem.set(
      inventoryRow.item,
      (stockByItem.get(inventoryRow.item) ?? 0) + inventoryRow.qty,
    );
  }

  return requests.map((rawRequest) => {
    const request = ReliefRequestSchema.parse(rawRequest);
    const region = regionsById.get(request.region_id);
    if (!region) {
      throw new Error(`Commander could not find region ${request.region_id}.`);
    }
    const requiredByItem = new Map();
    for (const item of request.items) {
      requiredByItem.set(item.item, (requiredByItem.get(item.item) ?? 0) + item.qty);
    }
    const availableSupply = [...requiredByItem.entries()].reduce(
      (total, [item, required]) => total + Math.min(required, stockByItem.get(item) ?? 0),
      0,
    );

    return RequestCandidateSchema.parse({
      request,
      region_name: region.name,
      population: region.population ?? 0,
      available_supply: availableSupply,
    });
  });
}

export function createCommanderAgent({
  db = supabase,
  eventBus = agentEventBus,
  supplyAgent = supplyInventoryAgent,
  routeAgent = routePlannerAgent,
  orderAgent = orderCoordinatorAgent,
  generate = generateStructured,
  getPendingRequests = () => loadPendingRequests(db),
  writeLog = (entry) => writeAgentLog({ db, eventBus, ...entry }),
} = {}) {
  let processing = false;
  let rerunRequested = false;
  let started = false;
  let resetting = false;
  let unsubscribe = [];
  const activeRiskTasks = new Set();
  const idleWaiters = new Set();

  function signalIdle() {
    if (processing || activeRiskTasks.size > 0) return;
    for (const resolve of idleWaiters) {
      resolve();
    }
    idleWaiters.clear();
  }

  function waitUntilIdle() {
    if (!processing && activeRiskTasks.size === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => idleWaiters.add(resolve));
  }

  async function processCandidate(candidate, priority) {
    await writeLog({
      agent: 'commander',
      event: 'request_prioritized',
      reasoning: priority.reason,
      source: priority.source,
    });

    try {
      const supplyPlan = SupplyPlanSchema.parse(await supplyAgent.run(candidate.request));
      const plan = await orderAgent.planShipments({
        request: candidate.request,
        supply_plan: supplyPlan,
      });
      const shipments = [];
      const notes = [...plan.notes];

      const resourcesBlocked = plan.blocked_by_resources || supplyPlan.shortfall.length > 0;
      if (resourcesBlocked) {
        notes.push('Request queued until its required supply and vehicle capacity are available.');
      } else {
        for (const shipment of plan.shipments) {
          const route = RoutePlanSchema.parse(await routeAgent.run({
            vehicle_id: shipment.vehicle_id,
            from_supplier_id: shipment.supplier_id,
            to_region_id: candidate.request.region_id,
          }));
          if (route.safe) {
            shipments.push({ ...shipment, route });
          } else {
            notes.push(`Vehicle ${shipment.vehicle_id} was queued because its route is unsafe.`);
          }
        }
      }

      const result = await orderAgent.run({
        request_id: candidate.request.id,
        supply_plan: supplyPlan,
        shipments,
        notes,
      });
      const status = result.status;
      const reasoning = status === 'planned'
        ? `Queued request ${candidate.request.id}; it will be replanned when resources or routes change.`
        : `Completed the dispatch pipeline for request ${candidate.request.id} with status ${status}.`;

      await writeLog({
        agent: 'commander',
        event: status === 'planned' ? 'request_queued' : 'request_pipeline_completed',
        reasoning,
        source: priority.source,
      });

      return {
        request_id: candidate.request.id,
        status,
        priority_reason: priority.reason,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await writeLog({
        agent: 'commander',
        event: 'request_pipeline_failed',
        reasoning: `Request ${candidate.request.id} could not complete its agent pipeline: ${message}`,
        source: 'fallback',
      });
      throw error;
    }
  }

  async function run(rawInput = {}) {
    const input = CommanderInputSchema.parse(rawInput);
    if (resetting) {
      return CommanderOutputSchema.parse({
        trigger: input.trigger,
        queued: false,
        processed: [],
        priorities: [],
      });
    }
    if (processing) {
      rerunRequested = true;
      return CommanderOutputSchema.parse({
        trigger: input.trigger,
        queued: true,
        processed: [],
        priorities: [],
      });
    }

    processing = true;
    const processed = [];
    const priorities = [];
    try {
      do {
        rerunRequested = false;
        const candidates = await getPendingRequests();
        const prioritized = await prioritizePendingRequests(candidates, generate);

        for (const priority of prioritized.priorities) {
          const candidate = candidates.find(
            ({ request }) => request.id === priority.request_id,
          );
          if (!candidate) {
            throw new Error(`Commander priority references unknown request ${priority.request_id}.`);
          }

          priorities.push({
            ...priority,
            source: prioritized.source,
          });
          processed.push(await processCandidate(candidate, {
            ...priority,
            source: prioritized.source,
          }));
        }
      } while (rerunRequested);

      return CommanderOutputSchema.parse({
        trigger: input.trigger,
        queued: false,
        processed,
        priorities,
      });
    } finally {
      processing = false;
      signalIdle();
    }
  }

  async function handleRiskZoneChanged(event) {
    if (resetting) return undefined;

    const task = (async () => {
      await orderAgent.handleRiskZoneChanged(event);
      await writeLog({
        agent: 'commander',
        event: 'risk_zone_processed',
        reasoning: `Processed risk zone ${event.zone.id} and checked affected active routes.`,
        source: 'rules',
      });
      return run({ trigger: 'risk_zone_changed' });
    })();
    activeRiskTasks.add(task);
    try {
      return await task;
    } finally {
      activeRiskTasks.delete(task);
      signalIdle();
    }
  }

  function start() {
    if (started) {
      return () => {};
    }
    started = true;

    unsubscribe = [
      eventBus.on('relief_request_created', () => run({ trigger: 'relief_request_created' })),
      eventBus.on('risk_zone_changed', handleRiskZoneChanged),
      eventBus.on('vehicle_updated', (vehicle) => (
        vehicle.status === 'idle' ? run({ trigger: 'vehicle_available' }) : undefined
      )),
      eventBus.on('order_updated', (order) => (
        order.status === 'delivered' ? run({ trigger: 'order_delivered' }) : undefined
      )),
    ];

    return stop;
  }

  function stop() {
    for (const removeListener of unsubscribe) {
      removeListener();
    }
    unsubscribe = [];
    started = false;
  }

  async function pauseForReset() {
    resetting = true;
    rerunRequested = false;
    stop();
    await waitUntilIdle();
    rerunRequested = false;
  }

  function resumeAfterReset() {
    if (!resetting) return;
    resetting = false;
    start();
  }

  return { run, start, stop, pauseForReset, resumeAfterReset };
}

export const commanderAgent = createCommanderAgent();
