import { z } from 'zod';
import { agentEventBus } from './agentEventBus.js';
import { RoutePlanSchema } from './agentContracts.js';
import { writeAgentLog } from './agentLog.js';
import { findIntersectingRiskZones, haversineDistanceKm } from './geo.js';
import { generateStructured, GeminiServiceError } from '../services/gemini.js';
import { supabase } from '../supabase.js';

const RouteExplanationSchema = z.object({
  reasoning: z.string().min(1).max(500),
});
const RouteInputSchema = z.object({
  vehicle_id: z.string(),
  from_supplier_id: z.string(),
  to_region_id: z.string(),
  origin: z.object({ lat: z.number(), lng: z.number() }).optional(),
});
const OSRMResponseSchema = z.object({
  routes: z.array(z.object({
    distance: z.number().nonnegative(),
    duration: z.number().nonnegative(),
    geometry: z.object({
      coordinates: z.array(z.tuple([z.number(), z.number()])).min(2),
    }),
  })).min(1),
});
const routeCache = new Map();

export function clearRouteCache() {
  routeCache.clear();
}

function routeCacheKey(start, end, via) {
  const coordinates = [start, ...(via ? [via] : []), end]
    .flatMap((point) => [point.lng, point.lat]);
  return coordinates
    .map((coordinate) => coordinate.toFixed(5))
    .join(',');
}

async function getOsrmRoutes(start, end, fetchImpl, cache, via) {
  const key = routeCacheKey(start, end, via);
  if (cache.has(key)) {
    return cache.get(key);
  }

  const stops = [start, ...(via ? [via] : []), end];
  const url = new URL(
    `https://router.project-osrm.org/route/v1/driving/`
    + stops.map((point) => `${point.lng},${point.lat}`).join(';'),
  );
  url.search = new URLSearchParams({
    overview: 'full',
    geometries: 'geojson',
    alternatives: 'true',
  }).toString();

  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`OSRM returned HTTP ${response.status}`);
  }

  const routes = OSRMResponseSchema.parse(await response.json()).routes;
  cache.set(key, routes);
  return routes;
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

  return {
    point: [
      start[0] + ((end[0] - start[0]) * fraction),
      start[1] + ((end[1] - start[1]) * fraction),
    ],
  };
}

function routeDirectionNearZone(geometry, zone) {
  const center = [zone.lng, zone.lat];
  let closest = Number.POSITIVE_INFINITY;
  let direction = null;
  for (let index = 0; index < geometry.length - 1; index += 1) {
    const start = geometry[index];
    const end = geometry[index + 1];
    const projection = projectToSegment(center, start, end).point;
    const distance = haversineDistanceKm(zone.lat, zone.lng, projection[1], projection[0]);
    if (distance >= closest) continue;

    const longitudeScale = Math.cos((zone.lat * Math.PI) / 180);
    const dx = (end[0] - start[0]) * longitudeScale;
    const dy = end[1] - start[1];
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    closest = distance;
    direction = { dx: dx / length, dy: dy / length };
  }
  return direction;
}

export function createDetourWaypoints(geometry, zones) {
  const intersectingZones = findIntersectingRiskZones(geometry, zones);
  const degreesPerKm = 180 / (Math.PI * 6371);
  return intersectingZones.flatMap((zone) => {
    const direction = routeDirectionNearZone(geometry, zone);
    if (!direction) return [];

    const latitudeScale = Math.max(0.01, Math.cos((zone.lat * Math.PI) / 180));
    const offsetKm = zone.radius_km * 1.5;
    return [1, -1].map((side) => {
      const offsetX = -direction.dy * offsetKm * side;
      const offsetY = direction.dx * offsetKm * side;
      return {
        zone_id: zone.id,
        point: {
          lng: zone.lng + ((offsetX * degreesPerKm) / latitudeScale),
          lat: zone.lat + (offsetY * degreesPerKm),
        },
      };
    });
  });
}

function assessRoutes(routes, zones, viaZoneId) {
  return routes.map((route) => {
    const intersections = findIntersectingRiskZones(route.geometry.coordinates, zones);
    return {
      route,
      intersections,
      safe: intersections.length === 0,
      viaZoneId,
    };
  });
}

export function createRoutePlannerAgent({
  db = supabase,
  eventBus = agentEventBus,
  fetchImpl = fetch,
  cache = routeCache,
  generate = generateStructured,
} = {}) {
  return {
    async run(rawInput) {
      const input = RouteInputSchema.parse(rawInput);
      const [supplierResult, regionResult, vehicleResult, zonesResult] = await Promise.all([
        db.from('suppliers').select('id,lat,lng').eq('id', input.from_supplier_id).single(),
        db.from('regions').select('id,lat,lng').eq('id', input.to_region_id).single(),
        db.from('vehicles').select('id,speed_kmph').eq('id', input.vehicle_id).single(),
        db.from('risk_zones')
          .select('id,lat,lng,radius_km,severity')
          .eq('active', true)
          .in('severity', ['high', 'severe']),
      ]);

      if (supplierResult.error) {
        throw new Error(`Route agent could not read supplier: ${supplierResult.error.message}`);
      }
      if (regionResult.error) {
        throw new Error(`Route agent could not read destination region: ${regionResult.error.message}`);
      }
      if (vehicleResult.error) {
        throw new Error(`Route agent could not read vehicle: ${vehicleResult.error.message}`);
      }
      if (zonesResult.error) {
        throw new Error(`Route agent could not read risk zones: ${zonesResult.error.message}`);
      }

      const start = input.origin ?? supplierResult.data;
      const end = regionResult.data;
      const zones = zonesResult.data;
      let plan;

      try {
        const routes = await getOsrmRoutes(start, end, fetchImpl, cache);
        const assessedRoutes = assessRoutes(routes, zones);
        const assessedCandidates = [...assessedRoutes];
        const detourWarnings = [];
        for (const unsafeRoute of assessedRoutes.filter((candidate) => !candidate.safe)) {
          const waypoints = createDetourWaypoints(
            unsafeRoute.route.geometry.coordinates,
            unsafeRoute.intersections,
          );
          for (const waypoint of waypoints) {
            try {
              const detourRoutes = await getOsrmRoutes(
                start,
                end,
                fetchImpl,
                cache,
                waypoint.point,
              );
              assessedCandidates.push(...assessRoutes(detourRoutes, zones, waypoint.zone_id));
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              detourWarnings.push(`Waypoint near ${waypoint.zone_id} failed: ${message}`);
            }
          }
        }

        const safeRoutes = assessedCandidates
          .filter((candidate) => candidate.safe)
          .sort((left, right) => left.route.duration - right.route.duration);
        const chosen = safeRoutes[0] ?? assessedCandidates
          .slice()
          .sort((left, right) => left.route.duration - right.route.duration)[0];
        const avoidedZoneIds = safeRoutes.length > 0
          ? [...new Set(assessedRoutes
            .filter((candidate) => candidate !== chosen)
            .flatMap((candidate) => candidate.intersections.map((zone) => zone.id)))]
          : [];

        plan = {
          vehicle_id: input.vehicle_id,
          from_supplier_id: input.from_supplier_id,
          to_region_id: input.to_region_id,
          distance_km: chosen.route.distance / 1000,
          eta_min: chosen.route.duration / 60,
          geometry: chosen.route.geometry.coordinates,
          avoided_zone_ids: avoidedZoneIds,
          safe: chosen.safe,
          reasoning: chosen.safe
            ? chosen.viaZoneId
              ? `Selected the fastest safe OSRM detour using a waypoint around ${chosen.viaZoneId}.`
              : `Selected the fastest of ${safeRoutes.length} safe OSRM route(s).`
            : `No safe route was found after checking ${assessedCandidates.length} OSRM candidate(s) around ${
              [...new Set(assessedCandidates.flatMap((candidate) => (
                candidate.intersections.map((zone) => zone.id)
              )))].join(', ') || 'active high/severe zones'
            }. Vehicle must remain held.${detourWarnings.length ? ` ${detourWarnings.join(' ')}` : ''}`,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const distanceKm = haversineDistanceKm(start.lat, start.lng, end.lat, end.lng);
        plan = {
          vehicle_id: input.vehicle_id,
          from_supplier_id: input.from_supplier_id,
          to_region_id: input.to_region_id,
          distance_km: distanceKm,
          eta_min: (distanceKm / vehicleResult.data.speed_kmph) * 60,
          geometry: [[start.lng, start.lat], [end.lng, end.lat]],
          avoided_zone_ids: [],
          safe: false,
          reasoning: `Warning: OSRM failed (${message}); straight-line fallback is not verified safe.`,
        };
        await writeAgentLog({
          db,
          eventBus,
          agent: 'route',
          event: 'osrm_fallback',
          reasoning: plan.reasoning,
          source: 'fallback',
        });
      }

      const validatedPlan = RoutePlanSchema.parse(plan);
      let explanation = validatedPlan.reasoning;
      let explanationSource = 'fallback';
      try {
        const generated = await generate(
          `Explain this already-determined route decision in one plain-English sentence. `
            + `Do not change the route or safety decision. Safe: ${validatedPlan.safe}. `
            + `Deterministic reason: ${validatedPlan.reasoning}. `
            + `Avoided risk zones: ${JSON.stringify(validatedPlan.avoided_zone_ids)}.`,
          RouteExplanationSchema,
        );
        explanation = RouteExplanationSchema.parse(generated).reasoning;
        explanationSource = 'llm';
      } catch (error) {
        if (!(error instanceof GeminiServiceError)) {
          throw error;
        }
      }

      const explainedPlan = RoutePlanSchema.parse({
        ...validatedPlan,
        reasoning: explanation,
      });
      await writeAgentLog({
        db,
        eventBus,
        agent: 'route',
        event: explainedPlan.safe ? 'route_planned' : 'route_rejected',
        reasoning: explainedPlan.reasoning,
        source: explanationSource,
      });
      return explainedPlan;
    },
  };
}

export const routePlannerAgent = createRoutePlannerAgent();
