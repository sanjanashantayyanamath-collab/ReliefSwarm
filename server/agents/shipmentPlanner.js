import { z } from 'zod';
import { ReliefRequestSchema, SupplyPlanSchema } from './agentContracts.js';
import { haversineDistanceKm } from './geo.js';

const ShipmentPlanInputSchema = z.object({
  request: ReliefRequestSchema,
  supply_plan: SupplyPlanSchema,
});
const ShipmentPlanOutputSchema = z.object({
  shipments: z.array(z.object({
    supplier_id: z.string(),
    vehicle_id: z.string(),
    items: z.array(z.object({
      item: z.string(),
      qty: z.number().int().positive(),
    })),
  })),
  notes: z.array(z.string()),
  blocked_by_resources: z.boolean(),
});

function bundleAllocations(allocations) {
  const bundles = new Map();
  for (const allocation of allocations) {
    const items = bundles.get(allocation.supplier_id) ?? [];
    items.push({ item: allocation.item, qty: allocation.qty });
    bundles.set(allocation.supplier_id, items);
  }
  return [...bundles.entries()].map(([supplier_id, items]) => ({ supplier_id, items }));
}

function splitItemsAcrossCapacity(items, capacity) {
  let remainingCapacity = capacity;
  const assigned = [];
  const remainder = [];

  for (const item of items) {
    const assignedQty = Math.min(item.qty, remainingCapacity);
    if (assignedQty > 0) {
      assigned.push({ item: item.item, qty: assignedQty });
      remainingCapacity -= assignedQty;
    }

    const remainingQty = item.qty - assignedQty;
    if (remainingQty > 0) {
      remainder.push({ item: item.item, qty: remainingQty });
    }
  }

  return { assigned, remainder };
}

export function createShipmentPlanner({ db }) {
  return async function planShipments(rawInput) {
    const input = ShipmentPlanInputSchema.parse(rawInput);
    const [supplierResult, vehicleResult, regionResult] = await Promise.all([
      db.from('suppliers').select('id,lat,lng'),
      db.from('vehicles').select('*').eq('status', 'idle'),
      db.from('regions').select('id,lat,lng').eq('id', input.request.region_id).single(),
    ]);

    if (supplierResult.error) {
      throw new Error(`Order coordinator could not read suppliers: ${supplierResult.error.message}`);
    }
    if (vehicleResult.error) {
      throw new Error(`Order coordinator could not read idle vehicles: ${vehicleResult.error.message}`);
    }
    if (regionResult.error) {
      throw new Error(`Order coordinator could not read request region: ${regionResult.error.message}`);
    }

    const suppliersById = new Map(supplierResult.data.map((supplier) => [supplier.id, supplier]));
    const availableVehicles = vehicleResult.data.slice();
    const shipments = [];
    const notes = [];
    let blockedByResources = false;
    const supplierBundles = bundleAllocations(input.supply_plan.allocations).sort((left, right) => {
      const leftSupplier = suppliersById.get(left.supplier_id);
      const rightSupplier = suppliersById.get(right.supplier_id);
      if (!leftSupplier || !rightSupplier) {
        throw new Error('Supply plan references an unknown supplier.');
      }

      return haversineDistanceKm(
        leftSupplier.lat,
        leftSupplier.lng,
        regionResult.data.lat,
        regionResult.data.lng,
      ) - haversineDistanceKm(
        rightSupplier.lat,
        rightSupplier.lng,
        regionResult.data.lat,
        regionResult.data.lng,
      );
    });

    for (const bundle of supplierBundles) {
      const supplier = suppliersById.get(bundle.supplier_id);
      let remainingItems = bundle.items;

      while (remainingItems.length > 0) {
        const candidates = availableVehicles
          .map((vehicle) => ({
            vehicle,
            distance: haversineDistanceKm(
              vehicle.lat,
              vehicle.lng,
              supplier.lat,
              supplier.lng,
            ),
          }))
          .sort((left, right) => left.distance - right.distance);
        const totalRemaining = remainingItems.reduce((sum, item) => sum + item.qty, 0);
        const chosen = candidates.find(({ vehicle }) => vehicle.capacity_units >= totalRemaining)
          ?? candidates[0];

        if (!chosen) {
          notes.push(`No idle vehicle remains for supplier ${supplier.id}.`);
          blockedByResources = true;
          break;
        }

        const { assigned, remainder } = splitItemsAcrossCapacity(
          remainingItems,
          chosen.vehicle.capacity_units,
        );
        if (assigned.length === 0) {
          notes.push(`No usable capacity remains on vehicle ${chosen.vehicle.id}.`);
          blockedByResources = true;
          break;
        }

        availableVehicles.splice(
          availableVehicles.findIndex((vehicle) => vehicle.id === chosen.vehicle.id),
          1,
        );
        remainingItems = remainder;
        shipments.push({
          supplier_id: supplier.id,
          vehicle_id: chosen.vehicle.id,
          items: assigned,
        });
      }
    }

    if (input.supply_plan.shortfall.length > 0) {
      notes.push(`Supply shortfall: ${input.supply_plan.shortfall.map(
        ({ item, qty }) => `${qty} ${item}`,
      ).join(', ')}.`);
    }

    return ShipmentPlanOutputSchema.parse({
      shipments,
      notes,
      blocked_by_resources: blockedByResources,
    });
  };
}
