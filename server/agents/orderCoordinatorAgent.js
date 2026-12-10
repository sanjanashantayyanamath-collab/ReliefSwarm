import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { agentEventBus } from './agentEventBus.js';
import {
  ReliefRequestSchema,
  RoutePlanSchema,
  SupplyPlanSchema,
} from './agentContracts.js';
import { writeAgentLog } from './agentLog.js';
import { findIntersectingRiskZones } from './geo.js';
import { routePlannerAgent } from './routePlannerAgent.js';
import { createShipmentPlanner } from './shipmentPlanner.js';
import { supplyInventoryAgent } from './supplyInventoryAgent.js';
import { generateStructured, GeminiServiceError } from '../services/gemini.js';
import { supabase } from '../supabase.js';

const PlannedShipmentSchema = z.object({
  supplier_id: z.string(),
  vehicle_id: z.string(),
  items: z.array(z.object({
    item: z.string(),
    qty: z.number().int().positive(),
  })),
  route: RoutePlanSchema,
});
const CoordinatorInputSchema = z.object({
  request_id: z.string(),
  supply_plan: SupplyPlanSchema.optional(),
  shipments: z.array(PlannedShipmentSchema).optional(),
  notes: z.array(z.string()).optional(),
});
const CoordinatorOutputSchema = z.object({
  request_id: z.string(),
  status: z.enum(['planned', 'dispatched', 'failed']),
  orders: z.array(z.object({
    id: z.string(),
    supplier_id: z.string(),
    vehicle_id: z.string(),
    items: z.array(z.object({ item: z.string(), qty: z.number().int().positive() })),
    route: RoutePlanSchema,
  })),
  supply_plan: SupplyPlanSchema,
  notes: z.array(z.string()),
});
const DispatchSummarySchema = z.object({
  summary: z.string().min(1).max(500),
});
const RiskZoneEventSchema = z.object({
  zone: z.object({
    id: z.string(),
    lat: z.number(),
    lng: z.number(),
    radius_km: z.number().positive(),
    severity: z.enum(['low', 'medium', 'high', 'severe']),
    source: z.enum(['weather', 'simulated']),
    active: z.boolean().optional(),
  }),
});

async function updateInventoryForDispatch(db, shipments) {
  const quantities = new Map();
  for (const shipment of shipments) {
    for (const item of shipment.items) {
      const key = `${shipment.supplier_id}:${item.item}`;
      quantities.set(key, (quantities.get(key) ?? 0) + item.qty);
    }
  }

  const changes = [];
  try {
    for (const [key, quantity] of quantities) {
      const separatorIndex = key.indexOf(':');
      const supplier_id = key.slice(0, separatorIndex);
      const item = key.slice(separatorIndex + 1);
      const { data: inventoryRow, error: readError } = await db
        .from('inventory')
        .select('id,qty')
        .eq('supplier_id', supplier_id)
        .eq('item', item)
        .single();
      if (readError) {
        throw new Error(`Could not read ${item} stock at ${supplier_id}: ${readError.message}`);
      }
      if (inventoryRow.qty < quantity) {
        throw new Error(`Stock changed before dispatch for ${item} at ${supplier_id}.`);
      }

      const { data, error } = await db
        .from('inventory')
        .update({ qty: inventoryRow.qty - quantity })
        .eq('id', inventoryRow.id)
        .eq('qty', inventoryRow.qty)
        .select('id')
        .maybeSingle();
      if (error || !data) {
        throw new Error(
          `Could not reserve ${item} stock at ${supplier_id}: ${error?.message ?? 'stock changed concurrently'}`,
        );
      }
      changes.push({ id: inventoryRow.id, before: inventoryRow.qty, after: inventoryRow.qty - quantity });
    }
  } catch (error) {
    const compensationErrors = await restoreInventory(db, changes);
    const message = error instanceof Error ? error.message : String(error);
    const compensationDetail = compensationErrors.length > 0
      ? ` Inventory rollback also failed: ${compensationErrors.join('; ')}`
      : '';
    throw new Error(`${message}${compensationDetail}`);
  }

  return changes;
}

async function restoreInventory(db, changes) {
  const errors = [];
  for (const change of changes.reverse()) {
    const { error } = await db
      .from('inventory')
      .update({ qty: change.before })
      .eq('id', change.id)
      .eq('qty', change.after);
    if (error) {
      errors.push(error.message);
    }
  }
  return errors;
}

export function createOrderCoordinatorAgent({
  db = supabase,
  eventBus = agentEventBus,
  supplyAgent = supplyInventoryAgent,
  routeAgent = routePlannerAgent,
  generate = generateStructured,
} = {}) {
  const planShipmentCandidates = createShipmentPlanner({ db });

  return {
    async planShipments(rawInput) {
      return planShipmentCandidates(rawInput);
    },

    async run(rawInput) {
      const input = CoordinatorInputSchema.parse(rawInput);
      const { data: rawRequest, error: requestError } = await db
        .from('relief_requests')
        .select('*')
        .eq('id', input.request_id)
        .single();
      if (requestError) {
        throw new Error(`Order coordinator could not read request: ${requestError.message}`);
      }

      const request = ReliefRequestSchema.parse(rawRequest);
      const supplyPlan = SupplyPlanSchema.parse(
        input.supply_plan ?? await supplyAgent.run(request),
      );
      let shipments;
      let notes;

      if (input.shipments !== undefined) {
        notes = input.notes ?? [];
        shipments = input.shipments.filter((shipment) => {
          if (shipment.route.safe) {
            return true;
          }
          notes.push(`Vehicle ${shipment.vehicle_id} was not dispatched because its route is unsafe.`);
          return false;
        });
      } else {
        const shipmentPlan = await planShipmentCandidates({
          request,
          supply_plan: supplyPlan,
        });
        notes = shipmentPlan.notes;
        shipments = [];
        for (const candidate of shipmentPlan.shipments) {
          const route = RoutePlanSchema.parse(await routeAgent.run({
            vehicle_id: candidate.vehicle_id,
            from_supplier_id: candidate.supplier_id,
            to_region_id: request.region_id,
          }));
          if (route.safe) {
            shipments.push({ ...candidate, route });
          } else {
            notes.push(`Vehicle ${candidate.vehicle_id} was not dispatched because its route is unsafe.`);
          }
        }
      }

      if (shipments.length === 0) {
        const status = supplyPlan.allocations.length === 0 && supplyPlan.shortfall.length === 0
          ? 'failed'
          : 'planned';
        const { data: updatedRequest, error } = await db
          .from('relief_requests')
          .update({ status })
          .eq('id', request.id);
        if (error) {
          throw new Error(`Could not update request status: ${error.message}`);
        }
        await eventBus.emit('request_updated', updatedRequest ?? { ...rawRequest, status });
        await writeAgentLog({
          db,
          eventBus,
          agent: 'order',
          event: 'dispatch_not_started',
          reasoning: notes.join(' ') || 'No supply could be allocated to this request.',
          source: 'rules',
        });
        return CoordinatorOutputSchema.parse({
          request_id: request.id,
          status,
          orders: [],
          supply_plan: supplyPlan,
          notes,
        });
      }

      const orderRows = shipments.map((shipment) => ({
        id: randomUUID(),
        request_id: request.id,
        supplier_id: shipment.supplier_id,
        vehicle_id: shipment.vehicle_id,
        items: shipment.items,
        status: 'created',
        route: shipment.route,
      }));
      const { data: createdOrders, error: orderError } = await db
        .from('orders')
        .insert(orderRows)
        .select('*');
      if (orderError) {
        throw new Error(`Could not create dispatch orders: ${orderError.message}`);
      }

      let inventoryChanges = [];
      const updatedVehicleIds = [];
      try {
        inventoryChanges = await updateInventoryForDispatch(db, shipments);

        const orderIds = createdOrders.map((order) => order.id);
        const { data: dispatchedOrders, error: dispatchError } = await db
          .from('orders')
          .update({ status: 'dispatched' })
          .in('id', orderIds)
          .select('*');
        if (dispatchError) {
          throw new Error(`Could not mark orders dispatched: ${dispatchError.message}`);
        }

        for (const shipment of shipments) {
          const { data, error } = await db
            .from('vehicles')
            .update({ status: 'en_route' })
            .eq('id', shipment.vehicle_id)
            .eq('status', 'idle')
            .select('id')
            .maybeSingle();
          if (error || !data) {
            throw new Error(
              `Could not dispatch vehicle ${shipment.vehicle_id}: ${error?.message ?? 'vehicle is no longer idle'}`,
            );
          }
          updatedVehicleIds.push(shipment.vehicle_id);
          const { data: vehicle, error: vehicleReadError } = await db
            .from('vehicles')
            .select('*')
            .eq('id', shipment.vehicle_id)
            .single();
          if (vehicleReadError) {
            throw new Error(`Could not read dispatched vehicle ${shipment.vehicle_id}: ${vehicleReadError.message}`);
          }
          await eventBus.emit('vehicle_updated', {
            ...vehicle,
            status: 'en_route',
          });
        }

        const { data: updatedRequest, error: requestUpdateError } = await db
          .from('relief_requests')
          .update({ status: 'dispatched' })
          .eq('id', request.id)
          .select('*')
          .single();
        if (requestUpdateError) {
          throw new Error(`Could not mark relief request dispatched: ${requestUpdateError.message}`);
        }

        const fallbackSummary = `Dispatched ${dispatchedOrders.length} order(s) with available stock and safe routes.`;
        let summary = fallbackSummary;
        let summarySource = 'fallback';
        try {
          const generated = await generate(
            `Summarize this deterministic relief dispatch in one short, plain-English sentence. `
              + `Do not change or second-guess the decision. Request urgency: ${request.urgency}. `
              + `Orders: ${JSON.stringify(dispatchedOrders.map((order) => ({
                supplier_id: order.supplier_id,
                vehicle_id: order.vehicle_id,
                items: order.items,
                safe: order.route?.safe,
              })))}. Supply shortfall: ${JSON.stringify(supplyPlan.shortfall)}.`,
            DispatchSummarySchema,
          );
          summary = DispatchSummarySchema.parse(generated).summary;
          summarySource = 'llm';
        } catch (error) {
          if (!(error instanceof GeminiServiceError)) {
            throw error;
          }
        }

        await writeAgentLog({
          db,
          eventBus,
          agent: 'order',
          event: 'orders_dispatched',
          reasoning: summary,
          source: summarySource,
        });
        for (const order of dispatchedOrders) {
          await eventBus.emit('order_updated', order);
        }
        await eventBus.emit('request_updated', {
          ...updatedRequest,
          status: 'dispatched',
        });

        return CoordinatorOutputSchema.parse({
          request_id: request.id,
          status: 'dispatched',
          orders: dispatchedOrders.map((order) => ({
            id: order.id,
            supplier_id: order.supplier_id,
            vehicle_id: order.vehicle_id,
            items: order.items,
            route: order.route,
          })),
          supply_plan: supplyPlan,
          notes,
        });
      } catch (error) {
        const compensationErrors = [];
        for (const vehicleId of updatedVehicleIds) {
          const { error: vehicleRestoreError } = await db
            .from('vehicles')
            .update({ status: 'idle' })
            .eq('id', vehicleId);
          if (vehicleRestoreError) {
            compensationErrors.push(vehicleRestoreError.message);
          }
        }

        compensationErrors.push(...await restoreInventory(db, inventoryChanges));
        const { error: deleteError } = await db
          .from('orders')
          .delete()
          .in('id', createdOrders.map((order) => order.id));
        if (deleteError) {
          compensationErrors.push(deleteError.message);
        }

        const detail = error instanceof Error ? error.message : String(error);
        const { error: requestStatusError } = await db
          .from('relief_requests')
          .update({ status: 'failed' })
          .eq('id', request.id);
        if (requestStatusError) {
          compensationErrors.push(requestStatusError.message);
        } else {
          await eventBus.emit('request_updated', { ...rawRequest, status: 'failed' });
        }

        try {
          await writeAgentLog({
            db,
            eventBus,
            agent: 'order',
            event: 'dispatch_failed',
            reasoning: detail,
            source: 'fallback',
          });
        } catch (logError) {
          compensationErrors.push(logError instanceof Error ? logError.message : String(logError));
        }

        const compensationDetail = compensationErrors.length > 0
          ? ` Compensation also failed: ${compensationErrors.join('; ')}`
          : '';
        throw new Error(`Dispatch failed: ${detail}.${compensationDetail}`);
      }
    },

    async handleRiskZoneChanged(rawEvent) {
      const { zone } = RiskZoneEventSchema.parse(rawEvent);
      if (zone.active === false || (zone.severity !== 'high' && zone.severity !== 'severe')) {
        const [delayedOrdersResult, zonesResult] = await Promise.all([
          db.from('orders')
            .select('id,request_id,vehicle_id,route')
            .eq('status', 'delayed'),
          db.from('risk_zones')
            .select('id,lat,lng,radius_km,severity')
            .eq('active', true)
            .in('severity', ['high', 'severe']),
        ]);
        if (delayedOrdersResult.error) {
          throw new Error(`Could not read delayed orders: ${delayedOrdersResult.error.message}`);
        }
        if (zonesResult.error) {
          throw new Error(`Could not read active risk zones: ${zonesResult.error.message}`);
        }

        let resumed = 0;
        for (const order of delayedOrdersResult.data) {
          const route = RoutePlanSchema.safeParse(order.route);
          if (!route.success || !route.data.safe
            || findIntersectingRiskZones(route.data.geometry, zonesResult.data).length > 0) {
            continue;
          }

          const { data: updatedOrder, error: orderError } = await db
            .from('orders')
            .update({ status: 'dispatched' })
            .eq('id', order.id)
            .eq('status', 'delayed')
            .select('*')
            .single();
          if (orderError) {
            throw new Error(`Could not resume order ${order.id}: ${orderError.message}`);
          }
          const { data: vehicle, error: vehicleError } = await db
            .from('vehicles')
            .update({ status: 'en_route' })
            .eq('id', order.vehicle_id)
            .select('*')
            .single();
          if (vehicleError) {
            throw new Error(`Could not resume vehicle ${order.vehicle_id}: ${vehicleError.message}`);
          }

          await writeAgentLog({
            db,
            eventBus,
            agent: 'order',
            event: 'route_resumed',
            reasoning: `Resumed order ${order.id}; the cleared risk zone no longer intersects its route.`,
            source: 'rules',
          });
          await eventBus.emit('order_updated', updatedOrder);
          await eventBus.emit('vehicle_updated', vehicle);
          resumed += 1;
        }

        return { rerouted: 0, delayed: 0, resumed };
      }

      const { data: activeOrders, error: ordersError } = await db
        .from('orders')
        .select('id,request_id,vehicle_id,supplier_id,route')
        .eq('status', 'dispatched');
      if (ordersError) {
        throw new Error(`Could not read active orders for re-routing: ${ordersError.message}`);
      }

      let rerouted = 0;
      let delayed = 0;
      for (const order of activeOrders) {
        const route = RoutePlanSchema.safeParse(order.route);
        if (!route.success || !findIntersectingRiskZones(route.data.geometry, [zone]).length) {
          continue;
        }

        const [vehicleResult, requestResult] = await Promise.all([
          db.from('vehicles').select('id,lat,lng').eq('id', order.vehicle_id).single(),
          db.from('relief_requests').select('region_id').eq('id', order.request_id).single(),
        ]);
        if (vehicleResult.error) {
          throw new Error(`Could not read vehicle ${order.vehicle_id} for re-routing: ${vehicleResult.error.message}`);
        }
        if (requestResult.error) {
          throw new Error(`Could not read request ${order.request_id} for re-routing: ${requestResult.error.message}`);
        }

        const replacement = RoutePlanSchema.parse(await routeAgent.run({
          vehicle_id: order.vehicle_id,
          from_supplier_id: order.supplier_id,
          to_region_id: requestResult.data.region_id,
          origin: { lat: vehicleResult.data.lat, lng: vehicleResult.data.lng },
        }));
        const zoneLabel = zone.id === 'Z_SIM1'
          ? 'simulated flood zone Z_SIM1'
          : zone.name ?? zone.id;
        const reasoning = replacement.safe
          ? `Re-routed due to ${zoneLabel}. ${replacement.reasoning}`
          : `Re-routing due to ${zoneLabel} failed. No safe replacement route exists; `
            + `vehicle ${order.vehicle_id} remains held and delayed. ${replacement.reasoning}`;

        if (replacement.safe) {
          const { data: updatedOrder, error } = await db
            .from('orders')
            .update({ route: replacement })
            .eq('id', order.id)
            .eq('status', 'dispatched')
            .select('*')
            .single();
          if (error) {
            throw new Error(`Could not save replacement route for order ${order.id}: ${error.message}`);
          }

          await writeAgentLog({
            db,
            eventBus,
            agent: 'order',
            event: 'order_rerouted',
            reasoning,
            source: 'rules',
          });
          await eventBus.emit('order_updated', updatedOrder);
          rerouted += 1;
        } else {
          const { data: delayedOrder, error: orderUpdateError } = await db
            .from('orders')
            .update({ status: 'delayed' })
            .eq('id', order.id)
            .select('*')
            .single();
          if (orderUpdateError) {
            throw new Error(`Could not pause unsafe order ${order.id}: ${orderUpdateError.message}`);
          }
          const { data: vehicle, error: vehicleUpdateError } = await db
            .from('vehicles')
            .update({ status: 'delayed' })
            .eq('id', order.vehicle_id)
            .select('*')
            .single();
          if (vehicleUpdateError) {
            throw new Error(`Could not pause vehicle ${order.vehicle_id}: ${vehicleUpdateError.message}`);
          }

          await writeAgentLog({
            db,
            eventBus,
            agent: 'order',
            event: 'reroute_blocked',
            reasoning,
            source: 'rules',
          });
          await eventBus.emit('order_updated', delayedOrder);
          await eventBus.emit('vehicle_updated', vehicle);
          delayed += 1;
        }
      }

      return { rerouted, delayed };
    },
  };
}

export const orderCoordinatorAgent = createOrderCoordinatorAgent();
