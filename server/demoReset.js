const SEEDED_INVENTORY = [
  { supplier_id: 'S1', item: 'water_kits', qty: 800 },
  { supplier_id: 'S1', item: 'food_packets', qty: 600 },
  { supplier_id: 'S1', item: 'blankets', qty: 400 },
  { supplier_id: 'S2', item: 'food_packets', qty: 1500 },
  { supplier_id: 'S2', item: 'water_kits', qty: 300 },
  { supplier_id: 'S3', item: 'water_kits', qty: 1000 },
  { supplier_id: 'S3', item: 'blankets', qty: 500 },
  { supplier_id: 'S3', item: 'food_packets', qty: 400 },
  { supplier_id: 'S4', item: 'water_kits', qty: 1200 },
  { supplier_id: 'S4', item: 'blankets', qty: 700 },
  { supplier_id: 'S5', item: 'medical_kits', qty: 600 },
  { supplier_id: 'S5', item: 'water_kits', qty: 200 },
  { supplier_id: 'S6', item: 'fuel_litres', qty: 5000 },
];

const SEEDED_VEHICLES = [
  { id: 'V1', lat: 13.0285, lng: 77.5197, status: 'idle' },
  { id: 'V2', lat: 13.0707, lng: 77.7982, status: 'idle' },
  { id: 'V3', lat: 13.0230, lng: 77.5490, status: 'idle' },
  { id: 'V4', lat: 12.9170, lng: 77.4830, status: 'idle' },
  { id: 'V5', lat: 12.9170, lng: 77.4830, status: 'idle' },
  { id: 'V6', lat: 12.8456, lng: 77.6603, status: 'idle' },
  { id: 'V7', lat: 13.0990, lng: 77.3940, status: 'idle' },
  { id: 'V8', lat: 13.0707, lng: 77.7982, status: 'maintenance' },
];

function assertDatabaseSuccess(result, operation) {
  if (result.error) {
    throw new Error(`${operation} failed: ${result.error.message}`);
  }
  return result.data ?? [];
}

export function createDemoResetService({
  db,
  eventBus,
  pauseRuntime = async () => {},
  resumeRuntime = async () => {},
  clearRouteCache = () => {},
  writeLog = async () => {},
}) {
  let resetPromise = null;

  async function performReset() {
    let runtimePaused = false;
    try {
      await pauseRuntime();
      runtimePaused = true;
      clearRouteCache();

      // seed.sql inserts no rows into these tables, so every row is demo-created.
      const deletedOrders = assertDatabaseSuccess(
        await db.from('orders').delete().not('id', 'is', null).select('id'),
        'Could not delete demo orders',
      );
      const deletedRequests = assertDatabaseSuccess(
        await db.from('relief_requests').delete().not('id', 'is', null).select('id'),
        'Could not delete demo relief requests',
      );
      const deletedZones = assertDatabaseSuccess(
        await db.from('risk_zones').delete().eq('id', 'Z_SIM1').select('*'),
        'Could not remove simulated flood zone',
      );

      const restoredInventory = [];
      for (const stock of SEEDED_INVENTORY) {
        const rows = assertDatabaseSuccess(
          await db.from('inventory')
            .update({ qty: stock.qty })
            .eq('supplier_id', stock.supplier_id)
            .eq('item', stock.item)
            .select('id,supplier_id,item,qty'),
          `Could not restore ${stock.item} stock at ${stock.supplier_id}`,
        );
        if (rows.length !== 1) {
          throw new Error(
            `Expected one ${stock.item} inventory row at ${stock.supplier_id}; found ${rows.length}.`,
          );
        }
        restoredInventory.push(rows[0]);
      }

      const restoredVehicles = [];
      for (const vehicle of SEEDED_VEHICLES) {
        const rows = assertDatabaseSuccess(
          await db.from('vehicles')
            .update({
              lat: vehicle.lat,
              lng: vehicle.lng,
              status: vehicle.status,
            })
            .eq('id', vehicle.id)
            .select('id,type,capacity_units,speed_kmph,lat,lng,status'),
          `Could not restore vehicle ${vehicle.id}`,
        );
        if (rows.length !== 1) {
          throw new Error(`Expected vehicle ${vehicle.id}; found ${rows.length}.`);
        }
        restoredVehicles.push(rows[0]);
      }

      await writeLog({
        agent: 'commander',
        event: 'demo_reset',
        reasoning: `Reset demo state: removed ${deletedRequests.length} request(s), `
          + `${deletedOrders.length} order(s), and ${deletedZones.length} simulated zone(s); `
          + 'restored seeded inventory and vehicle positions/statuses. Agent logs were retained.',
        source: 'rules',
      });

      if (deletedZones.length > 0) {
        await eventBus.emit('risk_zone_changed', {
          zone: { ...deletedZones[0], active: false },
          previous: deletedZones[0],
        });
      }
      for (const vehicle of restoredVehicles) {
        await eventBus.emit('vehicle_updated', vehicle);
      }

      const summary = {
        reset: true,
        removed_orders: deletedOrders.length,
        removed_requests: deletedRequests.length,
        removed_zones: deletedZones.length,
        restored_inventory: restoredInventory.length,
        restored_vehicles: restoredVehicles.length,
      };
      await eventBus.emit('state_reset', summary);
      return summary;
    } finally {
      if (runtimePaused) {
        await resumeRuntime();
      }
    }
  }

  async function reset() {
    if (resetPromise) {
      return resetPromise;
    }

    const operation = performReset();
    resetPromise = operation;
    try {
      return await operation;
    } finally {
      if (resetPromise === operation) {
        resetPromise = null;
      }
    }
  }

  return { reset, isResetting: () => resetPromise !== null };
}
