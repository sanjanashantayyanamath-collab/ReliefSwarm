import { z } from 'zod';
import { agentEventBus } from './agentEventBus.js';
import { writeAgentLog } from './agentLog.js';
import { supabase } from '../supabase.js';

const FleetInputSchema = z.object({});
const VehicleSchema = z.object({
  id: z.string(),
  type: z.string(),
  capacity_units: z.number(),
  speed_kmph: z.number(),
  lat: z.number(),
  lng: z.number(),
  status: z.enum(['idle', 'en_route', 'delayed', 'maintenance']),
});
const FleetOutputSchema = z.object({
  vehicles: z.array(VehicleSchema),
  moved: z.number().int().nonnegative(),
});
const SIMULATION_TIME_SCALE = 30;
const EARTH_RADIUS_KM = 6371;

function distanceKm(first, second) {
  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const latitudeDelta = toRadians(second[1] - first[1]);
  const longitudeDelta = toRadians(second[0] - first[0]);
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(toRadians(first[1]))
      * Math.cos(toRadians(second[1]))
      * Math.sin(longitudeDelta / 2) ** 2;

  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(haversine));
}

function projectToSegment(point, start, end) {
  const latitudeScale = Math.cos((point[1] * Math.PI) / 180);
  const startX = start[0] * latitudeScale;
  const endX = end[0] * latitudeScale;
  const pointX = point[0] * latitudeScale;
  const deltaX = endX - startX;
  const deltaY = end[1] - start[1];
  const lengthSquared = deltaX ** 2 + deltaY ** 2;
  const fraction = lengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, ((pointX - startX) * deltaX
      + (point[1] - start[1]) * deltaY) / lengthSquared));

  return [
    start[0] + (end[0] - start[0]) * fraction,
    start[1] + (end[1] - start[1]) * fraction,
  ];
}

export function advanceAlongRoute(geometry, currentPosition, distanceToTravelKm) {
  if (geometry.length === 0) {
    throw new Error('Cannot advance a vehicle on an empty route.');
  }
  if (geometry.length === 1) {
    return { position: geometry[0], completed: true };
  }

  const point = [currentPosition.lng, currentPosition.lat];
  let closestSegmentIndex = 0;
  let closestPoint = geometry[0];
  let closestDistance = Number.POSITIVE_INFINITY;

  for (let index = 0; index < geometry.length - 1; index += 1) {
    const projection = projectToSegment(point, geometry[index], geometry[index + 1]);
    const distance = distanceKm(point, projection);
    if (distance < closestDistance) {
      closestDistance = distance;
      closestSegmentIndex = index;
      closestPoint = projection;
    }
  }

  let remainingDistance = distanceToTravelKm;
  let position = closestPoint;
  const remainingRoute = [closestPoint, ...geometry.slice(closestSegmentIndex + 1)];

  for (let index = 0; index < remainingRoute.length - 1; index += 1) {
    const start = remainingRoute[index];
    const end = remainingRoute[index + 1];
    const segmentDistance = distanceKm(start, end);

    if (segmentDistance <= remainingDistance) {
      remainingDistance -= segmentDistance;
      position = end;
      continue;
    }

    const fraction = segmentDistance === 0 ? 1 : remainingDistance / segmentDistance;
    position = [
      start[0] + (end[0] - start[0]) * fraction,
      start[1] + (end[1] - start[1]) * fraction,
    ];
    remainingDistance = 0;
    break;
  }

  const destination = geometry[geometry.length - 1];
  return {
    position,
    completed: distanceKm(position, destination) < 0.001,
  };
}

export function createFleetTrackerAgent({
  db = supabase,
  eventBus = agentEventBus,
} = {}) {
  return {
    async run(rawInput = {}) {
      FleetInputSchema.parse(rawInput);
      const [vehicleResult, orderResult] = await Promise.all([
        db.from('vehicles').select('*'),
        db.from('orders')
          .select('id,request_id,vehicle_id,route,status')
          .in('status', ['created', 'dispatched']),
      ]);
      if (vehicleResult.error) {
        throw new Error(`Fleet agent could not read vehicles: ${vehicleResult.error.message}`);
      }
      if (orderResult.error) {
        throw new Error(`Fleet agent could not read active orders: ${orderResult.error.message}`);
      }

      const vehiclesById = new Map(vehicleResult.data.map((vehicle) => [vehicle.id, vehicle]));
      const activeOrdersByVehicle = new Map(
        orderResult.data
          .filter((order) => order.status === 'dispatched')
          .map((order) => [order.vehicle_id, order]),
      );
      const creatingOrderVehicleIds = new Set(
        orderResult.data
          .filter((order) => order.status === 'created')
          .map((order) => order.vehicle_id),
      );
      let moved = 0;

      for (const vehicle of vehiclesById.values()) {
        if (vehicle.status !== 'en_route') {
          continue;
        }

        const order = activeOrdersByVehicle.get(vehicle.id);
        if (!order && creatingOrderVehicleIds.has(vehicle.id)) {
          continue;
        }
        const geometry = order?.route?.geometry;
        if (!Array.isArray(geometry) || geometry.length === 0) {
          const { error } = await db
            .from('vehicles')
            .update({ status: 'delayed' })
            .eq('id', vehicle.id);
          if (error) {
            throw new Error(`Fleet agent could not pause vehicle ${vehicle.id}: ${error.message}`);
          }
          await writeAgentLog({
            db,
            eventBus,
            agent: 'fleet',
            event: 'vehicle_route_missing',
            reasoning: `Vehicle ${vehicle.id} was paused because its active order has no route geometry.`,
            source: 'fallback',
          });
          await eventBus.emit('vehicle_updated', {
            ...vehicle,
            status: 'delayed',
          });
          continue;
        }

        const movement = advanceAlongRoute(
          geometry,
          vehicle,
          (vehicle.speed_kmph * SIMULATION_TIME_SCALE) / 3600,
        );
        const updatedVehicle = {
          lat: movement.position[1],
          lng: movement.position[0],
          status: movement.completed ? 'idle' : 'en_route',
        };
        const { data: savedVehicle, error: vehicleError } = await db
          .from('vehicles')
          .update(updatedVehicle)
          .eq('id', vehicle.id)
          .select('*')
          .single();
        if (vehicleError) {
          throw new Error(`Fleet agent could not update vehicle ${vehicle.id}: ${vehicleError.message}`);
        }

        if (movement.completed) {
          const { data: updatedOrder, error: orderError } = await db
            .from('orders')
            .update({ status: 'delivered' })
            .eq('id', order.id)
            .select('*')
            .single();
          if (orderError) {
            throw new Error(`Fleet agent could not complete order ${order.id}: ${orderError.message}`);
          }

          const { data: remainingOrders, error: remainingError } = await db
            .from('orders')
            .select('status')
            .eq('request_id', order.request_id);
          if (remainingError) {
            throw new Error(`Fleet agent could not check request completion: ${remainingError.message}`);
          }

          if (remainingOrders.length > 0 && remainingOrders.every((row) => row.status === 'delivered')) {
            const { data: updatedRequest, error: requestError } = await db
              .from('relief_requests')
              .update({ status: 'delivered' })
              .eq('id', order.request_id)
              .select('*')
              .single();
            if (requestError) {
              throw new Error(`Fleet agent could not complete request ${order.request_id}: ${requestError.message}`);
            }
            await eventBus.emit('request_updated', updatedRequest);
          }
          await eventBus.emit('order_updated', updatedOrder);
        }

        vehiclesById.set(vehicle.id, savedVehicle);
        moved += 1;
        await writeAgentLog({
          db,
          eventBus,
          agent: 'fleet',
          event: movement.completed ? 'vehicle_delivery_completed' : 'vehicle_updated',
          reasoning: movement.completed
            ? `Vehicle ${vehicle.id} reached its destination and completed order ${order.id}.`
            : `Vehicle ${vehicle.id} advanced along its route at ${SIMULATION_TIME_SCALE}x simulation speed.`,
          source: 'rules',
        });
        await eventBus.emit('vehicle_updated', savedVehicle);
      }

      return FleetOutputSchema.parse({
        vehicles: [...vehiclesById.values()].map((vehicle) => VehicleSchema.parse(vehicle)),
        moved,
      });
    },
  };
}

export const fleetTrackerAgent = createFleetTrackerAgent();

let activeFleetSimulation = null;

export function pauseFleetSimulation() {
  return activeFleetSimulation?.pauseAndWait() ?? Promise.resolve();
}

export function resumeFleetSimulation() {
  activeFleetSimulation?.resume();
}

export function startFleetSimulation({ intervalMs = 1000, agent = fleetTrackerAgent } = {}) {
  let running = false;
  let paused = false;
  const idleWaiters = new Set();
  const tick = async () => {
    if (running || paused) {
      return;
    }

    running = true;
    try {
      await agent.run({});
    } catch (error) {
      console.error('Fleet simulation tick failed:', error);
    } finally {
      running = false;
      for (const resolve of idleWaiters) {
        resolve();
      }
      idleWaiters.clear();
    }
  };
  const interval = setInterval(tick, intervalMs);
  const controller = {
    async pauseAndWait() {
      paused = true;
      if (running) {
        await new Promise((resolve) => idleWaiters.add(resolve));
      }
    },
    resume() {
      paused = false;
    },
  };
  activeFleetSimulation = controller;

  return () => {
    clearInterval(interval);
    if (activeFleetSimulation === controller) {
      activeFleetSimulation = null;
    }
  };
}
