import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentEventBus } from './agentEventBus.js';
import { createFleetTrackerAgent } from './fleetTrackerAgent.js';
import { pointHalfwayAlongRemainingRoute } from './floodPlacement.js';
import { createDetourWaypoints, createRoutePlannerAgent } from './routePlannerAgent.js';

const floodZone = {
  id: 'Z_SIM1',
  lat: 12.93,
  lng: 77.69,
  radius_km: 2,
  severity: 'severe',
  active: true,
};

function createRouteDb() {
  const rows = {
    suppliers: [{ id: 'S1', lat: 12.93, lng: 77.64 }],
    regions: [{ id: 'R2', lat: 12.93, lng: 77.74 }],
    vehicles: [{ id: 'V1', speed_kmph: 40 }],
    risk_zones: [floodZone],
    agent_logs: [],
  };

  return {
    rows,
    from(table) {
      const filters = [];
      const query = {
        select() {
          return this;
        },
        eq(column, value) {
          filters.push((row) => row[column] === value);
          return this;
        },
        in(column, values) {
          filters.push((row) => values.includes(row[column]));
          return this;
        },
        order() {
          return this;
        },
        single() {
          const data = rows[table].filter((row) => filters.every((filter) => filter(row)))[0] ?? null;
          return Promise.resolve({ data, error: data ? null : new Error(`${table} row not found`) });
        },
        insert(value) {
          rows[table].push(value);
          return Promise.resolve({ error: null });
        },
        then(resolve, reject) {
          const data = rows[table].filter((row) => filters.every((filter) => filter(row)));
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

function createFleetDb(vehicles, orders) {
  let vehicleUpdates = 0;
  return {
    get vehicleUpdates() {
      return vehicleUpdates;
    },
    from(table) {
      const filters = [];
      const query = {
        select() {
          return this;
        },
        in(column, values) {
          filters.push((row) => values.includes(row[column]));
          return this;
        },
        eq(column, value) {
          filters.push((row) => row[column] === value);
          return this;
        },
        update() {
          vehicleUpdates += table === 'vehicles' ? 1 : 0;
          throw new Error('A pending dispatch must not be updated by the fleet tick.');
        },
        then(resolve, reject) {
          const source = table === 'vehicles' ? vehicles : orders;
          const data = source.filter((row) => filters.every((filter) => filter(row)));
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

test('flood placement is halfway along the remaining active route', () => {
  const point = pointHalfwayAlongRemainingRoute(
    [[77.64, 12.93], [77.69, 12.93], [77.74, 12.93]],
    { lat: 12.93, lng: 77.65 },
  );

  assert.ok(point);
  assert.ok(point[0] > 77.65 && point[0] < 77.74);
  assert.ok(Math.abs(point[0] - 77.695) < 0.0001);
  assert.equal(point[1], 12.93);
});

test('route planner rejects unsafe alternatives and accepts a safe waypoint detour', async () => {
  const start = [77.64, 12.93];
  const end = [77.74, 12.93];
  const unsafeGeometry = [start, [floodZone.lng, floodZone.lat], end];
  const db = createRouteDb();
  const requestedWaypoints = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    const coordinates = url.pathname.split('/').at(-1).split(';').map((point) => (
      point.split(',').map(Number)
    ));

    if (coordinates.length === 2) {
      return {
        ok: true,
        async json() {
          return {
            routes: [
              { distance: 1000, duration: 300, geometry: { coordinates: unsafeGeometry } },
              { distance: 1200, duration: 400, geometry: { coordinates: unsafeGeometry } },
            ],
          };
        },
      };
    }

    const waypoint = coordinates[1];
    requestedWaypoints.push(waypoint);
    const safeSide = waypoint[1] > floodZone.lat;
    const geometry = safeSide
      ? [start, waypoint, end]
      : [start, [floodZone.lng, floodZone.lat], waypoint, end];
    return {
      ok: true,
      async json() {
        return {
          routes: [{
            distance: safeSide ? 2400 : 1400,
            duration: safeSide ? 600 : 200,
            geometry: { coordinates: geometry },
          }],
        };
      },
    };
  };
  const agent = createRoutePlannerAgent({
    db,
    eventBus: createAgentEventBus(),
    fetchImpl,
    cache: new Map(),
    generate: async () => ({ reasoning: 'The safe detour passes north of the flood zone.' }),
  });

  const plan = await agent.run({
    vehicle_id: 'V1',
    from_supplier_id: 'S1',
    to_region_id: 'R2',
  });

  assert.equal(requestedWaypoints.length, 2);
  assert.ok(requestedWaypoints[0][1] > floodZone.lat);
  assert.ok(requestedWaypoints[1][1] < floodZone.lat);
  assert.equal(plan.safe, true);
  assert.equal(plan.geometry[1][1] > floodZone.lat, true);
  assert.deepEqual(plan.avoided_zone_ids, ['Z_SIM1']);
});

test('fleet tick ignores a vehicle while its order is still being created', async () => {
  const vehicle = {
    id: 'V1',
    type: 'truck',
    capacity_units: 600,
    speed_kmph: 40,
    lat: 12.93,
    lng: 77.64,
    status: 'en_route',
  };
  const db = createFleetDb([vehicle], [{
    id: 'O1',
    request_id: 'REQ1',
    vehicle_id: 'V1',
    status: 'created',
    route: { geometry: [[77.64, 12.93], [77.74, 12.93]] },
  }]);
  const agent = createFleetTrackerAgent({ db, eventBus: createAgentEventBus() });

  const result = await agent.run({});

  assert.equal(result.moved, 0);
  assert.equal(result.vehicles[0].status, 'en_route');
  assert.equal(db.vehicleUpdates, 0);
});

test('detour waypoints are offset to either side of the intersected severe zone', () => {
  const waypoints = createDetourWaypoints(
    [[77.64, 12.93], [77.69, 12.93], [77.74, 12.93]],
    [floodZone],
  );

  assert.equal(waypoints.length, 2);
  assert.ok(waypoints[0].point.lat > floodZone.lat);
  assert.ok(waypoints[1].point.lat < floodZone.lat);
});
