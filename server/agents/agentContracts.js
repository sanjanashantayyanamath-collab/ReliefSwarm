import { z } from 'zod';

export const AGENT_NAMES = Object.freeze([
  'weather',
  'fleet',
  'supply',
  'route',
  'order',
  'commander',
]);

export const RiskZoneSchema = z.object({
  id: z.string(),
  lat: z.number(),
  lng: z.number(),
  radius_km: z.number().positive(),
  severity: z.enum(['low', 'medium', 'high', 'severe']),
  source: z.enum(['weather', 'simulated']),
});

export const ReliefRequestSchema = z.object({
  id: z.string(),
  region_id: z.string(),
  items: z.array(z.object({
    item: z.string(),
    qty: z.number().int().positive(),
  })),
  urgency: z.enum(['low', 'medium', 'high', 'critical']),
});

export const CreateReliefRequestSchema = ReliefRequestSchema.omit({ id: true });

export const SupplyPlanSchema = z.object({
  allocations: z.array(z.object({
    supplier_id: z.string(),
    item: z.string(),
    qty: z.number().int(),
  })),
  shortfall: z.array(z.object({
    item: z.string(),
    qty: z.number().int(),
  })),
});

export const RoutePlanSchema = z.object({
  vehicle_id: z.string(),
  from_supplier_id: z.string(),
  to_region_id: z.string(),
  distance_km: z.number(),
  eta_min: z.number(),
  geometry: z.array(z.tuple([z.number(), z.number()])),
  avoided_zone_ids: z.array(z.string()),
  safe: z.boolean(),
  reasoning: z.string(),
});

export const AgentLogSchema = z.object({
  agent: z.enum(AGENT_NAMES),
  event: z.string(),
  reasoning: z.string(),
  source: z.enum(['llm', 'rules', 'fallback']),
  created_at: z.string(),
});
