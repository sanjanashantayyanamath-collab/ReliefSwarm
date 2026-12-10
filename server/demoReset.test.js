import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoResetService } from './demoReset.js';

const seededInventory = [
  ['S1', 'water_kits', 800],
  ['S1', 'food_packets', 600],
  ['S1', 'blankets', 400],
  ['S2', 'food_packets', 1500],
  ['S2', 'water_kits', 300],
  ['S3', 'water_kits', 1000],
  ['S3', 'blankets', 500],
  ['S3', 'food_packets', 400],
  ['S4', 'water_kits', 1200],
  ['S4', 'blankets', 700],
  ['S5', 'medical_kits', 600],
  ['S5', 'water_kits', 200],
  ['S6', 'fuel_litres', 5000],
];

const seededVehicles = [
  ['V1', 13.0285, 77.5197, 'idle'],
  ['V2', 13.0707, 77.7982, 'idle'],
  ['V3', 13.0230, 77.5490, 'idle'],
  ['V4', 12.9170, 77.4830, 'idle'],
  ['V5', 12.9170, 77.4830, 'idle'],
  ['V6', 12.8456, 77.6603, 'idle'],
  ['V7', 13.0990, 77.3940, 'idle'],
  ['V8', 13.0707, 77.7982, 'maintenance'],
];

function createMockDb() {
  const rows = {
    orders: [
      { id: 'O1', request_id: 'REQ1' },
      { id: '', request_id: 'REQ2' },
    ],
    relief_requests: [
      { id: 'REQ1', status: 'dispatched' },
      { id: '', status: 'pending' },
    ],
    risk_zones: [
      { id: 'Z1', source: 'weather', active: true },
      { id: 'Z_SIM1', source: 'simulated', active: true },
    ],
    inventory: seededInventory.map(([supplier_id, item, qty], index) => ({
      id: index + 1,
      supplier_id,
      item,
      qty: qty - 1,
    })),
    vehicles: seededVehicles.map(([id], index) => ({
      id,
      type: index < 2 ? 'truck' : 'van',
      capacity_units: 600,
      speed_kmph: 40,
      lat: 0,
      lng: 0,
      status: 'en_route',
    })),
    agent_logs: [{ id: 1, agent: 'order', event: 'orders_dispatched' }],
  };

  const db = {
    rows,
    from(table) {
      let action = 'select';
      let values = {};
      const filters = [];
      const query = {
        delete() {
          action = 'delete';
          return this;
        },
        update(nextValues) {
          action = 'update';
          values = nextValues;
          return this;
        },
        eq(column, value) {
          filters.push((row) => row[column] === value);
          return this;
        },
        not(column, operator, value) {
          assert.equal(operator, 'is');
          assert.equal(value, null);
          filters.push((row) => row[column] !== null && row[column] !== undefined);
          return this;
        },
        select() {
          return this;
        },
        then(resolve, reject) {
          const matches = rows[table].filter((row) => filters.every((filter) => filter(row)));
          let data;
          if (action === 'delete') {
            const matchingRows = new Set(matches);
            rows[table] = rows[table].filter((row) => !matchingRows.has(row));
            data = matches;
          } else if (action === 'update') {
            for (const row of matches) Object.assign(row, values);
            data = matches;
          } else {
            data = matches;
          }
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
  return db;
}

test('demo reset restores seed state, keeps logs, emits refresh events, and is idempotent', async () => {
  const db = createMockDb();
  const events = [];
  const calls = { pause: 0, resume: 0, clearCache: 0, logs: 0 };
  const service = createDemoResetService({
    db,
    eventBus: {
      async emit(event, payload) {
        events.push({ event, payload });
      },
    },
    pauseRuntime: async () => { calls.pause += 1; },
    resumeRuntime: async () => { calls.resume += 1; },
    clearRouteCache: () => { calls.clearCache += 1; },
    writeLog: async (log) => {
      calls.logs += 1;
      db.rows.agent_logs.push(log);
    },
  });

  const first = await service.reset();

  assert.deepEqual(first, {
    reset: true,
    removed_orders: 2,
    removed_requests: 2,
    removed_zones: 1,
    restored_inventory: 13,
    restored_vehicles: 8,
  });
  assert.deepEqual(db.rows.orders, []);
  assert.deepEqual(db.rows.relief_requests, []);
  assert.deepEqual(db.rows.risk_zones.map((zone) => zone.id), ['Z1']);
  assert.equal(db.rows.agent_logs.length, 2);
  assert.deepEqual(
    db.rows.inventory.map(({ supplier_id, item, qty }) => [supplier_id, item, qty]),
    seededInventory,
  );
  assert.deepEqual(
    db.rows.vehicles.map(({ id, lat, lng, status }) => [id, lat, lng, status]),
    seededVehicles,
  );
  assert.ok(events.some(({ event, payload }) => (
    event === 'risk_zone_changed'
    && payload.zone.id === 'Z_SIM1'
    && payload.zone.active === false
  )));
  assert.ok(events.some(({ event }) => event === 'vehicle_updated'));
  assert.ok(events.some(({ event }) => event === 'state_reset'));

  const second = await service.reset();

  assert.deepEqual(second, {
    reset: true,
    removed_orders: 0,
    removed_requests: 0,
    removed_zones: 0,
    restored_inventory: 13,
    restored_vehicles: 8,
  });
  assert.equal(db.rows.agent_logs.length, 3);
  assert.deepEqual(calls, { pause: 2, resume: 2, clearCache: 2, logs: 2 });
  assert.equal(events.filter(({ event }) => event === 'state_reset').length, 2);
});
