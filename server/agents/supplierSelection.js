import { haversineDistanceKm } from './geo.js';

export function selectSupplierAllocations({ items, suppliers, inventory, region }) {
  const allocations = [];
  const shortfall = [];
  const requestedItems = new Map();

  for (const requestedItem of items) {
    requestedItems.set(
      requestedItem.item,
      (requestedItems.get(requestedItem.item) ?? 0) + requestedItem.qty,
    );
  }

  for (const [item, requestedQty] of requestedItems) {
    const suppliersByAvailabilityAndDistance = suppliers
      .map((supplier) => {
        const stock = inventory.find(
          (row) => row.supplier_id === supplier.id && row.item === item,
        );

        return {
          supplier,
          qty: stock?.qty ?? 0,
          distance: haversineDistanceKm(
            supplier.lat,
            supplier.lng,
            region.lat,
            region.lng,
          ),
        };
      })
      .sort((left, right) => (
        Number(right.qty > 0) - Number(left.qty > 0)
        || left.distance - right.distance
      ));

    let remaining = requestedQty;
    for (const candidate of suppliersByAvailabilityAndDistance) {
      if (remaining === 0) {
        break;
      }

      const qty = Math.min(remaining, candidate.qty);
      if (qty > 0) {
        allocations.push({
          supplier_id: candidate.supplier.id,
          item,
          qty,
        });
        remaining -= qty;
      }
    }

    if (remaining > 0) {
      shortfall.push({ item, qty: remaining });
    }
  }

  return { allocations, shortfall };
}
