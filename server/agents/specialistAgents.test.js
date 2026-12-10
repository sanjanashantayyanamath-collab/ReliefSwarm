import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceAlongRoute } from './fleetTrackerAgent.js';
import { findIntersectingRiskZones, routeIsUnsafe } from './geo.js';
import { selectSupplierAllocations } from './supplierSelection.js';
import { scoreWeatherRisk } from './weatherMonitorAgent.js';

test('weather scoring applies rainfall thresholds and wind gust escalation', () => {
  assert.equal(scoreWeatherRisk(4.99, 60), 'low');
  assert.equal(scoreWeatherRisk(5, 60), 'medium');
  assert.equal(scoreWeatherRisk(14.99, 60), 'medium');
  assert.equal(scoreWeatherRisk(15, 60), 'high');
  assert.equal(scoreWeatherRisk(30, 60), 'high');
  assert.equal(scoreWeatherRisk(30.01, 60), 'severe');
  assert.equal(scoreWeatherRisk(4, 60.01), 'medium');
  assert.equal(scoreWeatherRisk(30, 61), 'severe');
  assert.equal(scoreWeatherRisk(31, 61), 'severe');
});

test('route risk check uses haversine distance and ignores low and medium zones', () => {
  const geometry = [
    [77.65, 12.92],
    [77.69, 12.93],
    [77.73, 12.94],
  ];
  const zones = [
    { id: 'near', lat: 12.93, lng: 77.69, radius_km: 0.1, severity: 'severe' },
    { id: 'far', lat: 13.1, lng: 77.8, radius_km: 1, severity: 'high' },
    { id: 'medium', lat: 12.93, lng: 77.69, radius_km: 0.1, severity: 'medium' },
  ];

  assert.deepEqual(findIntersectingRiskZones(geometry, zones).map((zone) => zone.id), ['near']);
  assert.equal(routeIsUnsafe(geometry, zones), true);
  assert.equal(routeIsUnsafe(geometry, zones.slice(1)), false);
});

test('fleet movement advances from its current point without moving backward', () => {
  const movement = advanceAlongRoute(
    [[0, 0], [0.01, 0]],
    { lat: 0, lng: 0.005 },
    0.1,
  );

  assert.ok(movement.position[0] > 0.005);
  assert.equal(movement.completed, false);
});

test('supplier selection fills from stocked suppliers nearest the requested region', () => {
  const result = selectSupplierAllocations({
    items: [{ item: 'water_kits', qty: 12 }],
    suppliers: [
      { id: 'nearest_empty', lat: 12.93, lng: 77.74 },
      { id: 'near_stock', lat: 12.94, lng: 77.74 },
      { id: 'far_stock', lat: 13.1, lng: 77.8 },
    ],
    inventory: [
      { supplier_id: 'nearest_empty', item: 'water_kits', qty: 0 },
      { supplier_id: 'near_stock', item: 'water_kits', qty: 7 },
      { supplier_id: 'far_stock', item: 'water_kits', qty: 8 },
    ],
    region: { lat: 12.9387, lng: 77.7413 },
  });

  assert.deepEqual(result.allocations, [
    { supplier_id: 'near_stock', item: 'water_kits', qty: 7 },
    { supplier_id: 'far_stock', item: 'water_kits', qty: 5 },
  ]);
  assert.deepEqual(result.shortfall, []);
});

test('supplier selection aggregates duplicate requested items before allocating stock', () => {
  const result = selectSupplierAllocations({
    items: [
      { item: 'water_kits', qty: 4 },
      { item: 'water_kits', qty: 4 },
    ],
    suppliers: [{ id: 'S1', lat: 12.93, lng: 77.74 }],
    inventory: [{ supplier_id: 'S1', item: 'water_kits', qty: 5 }],
    region: { lat: 12.9387, lng: 77.7413 },
  });

  assert.deepEqual(result.allocations, [
    { supplier_id: 'S1', item: 'water_kits', qty: 5 },
  ]);
  assert.deepEqual(result.shortfall, [{ item: 'water_kits', qty: 3 }]);
});
