import { z } from 'zod';
import { ReliefRequestSchema, SupplyPlanSchema } from './agentContracts.js';
import { agentEventBus } from './agentEventBus.js';
import { writeAgentLog } from './agentLog.js';
import { selectSupplierAllocations } from './supplierSelection.js';
import { supabase } from '../supabase.js';

const SupplyInputSchema = ReliefRequestSchema;
const SupplyOutputSchema = SupplyPlanSchema;

export function createSupplyInventoryAgent({
  db = supabase,
  eventBus = agentEventBus,
} = {}) {
  return {
    async run(rawInput) {
      const request = SupplyInputSchema.parse(rawInput);
      const [regionResult, supplierResult, inventoryResult] = await Promise.all([
        db.from('regions').select('id,lat,lng').eq('id', request.region_id).single(),
        db.from('suppliers').select('id,lat,lng'),
        db.from('inventory').select('supplier_id,item,qty'),
      ]);

      if (regionResult.error) {
        throw new Error(`Supply agent could not read request region: ${regionResult.error.message}`);
      }
      if (supplierResult.error) {
        throw new Error(`Supply agent could not read suppliers: ${supplierResult.error.message}`);
      }
      if (inventoryResult.error) {
        throw new Error(`Supply agent could not read inventory: ${inventoryResult.error.message}`);
      }

      const plan = SupplyOutputSchema.parse(selectSupplierAllocations({
        items: request.items,
        suppliers: supplierResult.data,
        inventory: inventoryResult.data,
        region: regionResult.data,
      }));

      const allocatedUnits = plan.allocations.reduce((total, allocation) => total + allocation.qty, 0);
      const shortfallUnits = plan.shortfall.reduce((total, item) => total + item.qty, 0);
      await writeAgentLog({
        db,
        eventBus,
        agent: 'supply',
        event: 'supply_plan_created',
        reasoning: `Allocated ${allocatedUnits} units across ${new Set(
          plan.allocations.map((allocation) => allocation.supplier_id),
        ).size} suppliers; ${shortfallUnits} units remain unavailable.`,
        source: 'rules',
      });

      return SupplyOutputSchema.parse(plan);
    },
  };
}

export const supplyInventoryAgent = createSupplyInventoryAgent();
