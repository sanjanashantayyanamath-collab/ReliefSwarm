# ReliefSwarm: Scope Document (Step 2)

## 1. Goal
A multi-agent platform that, during a flood, autonomously: monitors weather and vehicles, finds available supplies, plans safe routes around risk zones, and dispatches relief orders. It must **re-plan automatically** when conditions change.

## 2. In scope / Out of scope

| In scope | Out of scope |
|---|---|
| One region: Bengaluru + surrounding districts | Multi-state / national coverage |
| Real weather from Open-Meteo + a "Simulate Flood" override | Satellite / flood-gauge integrations |
| Mock suppliers, inventory and vehicles in Postgres | Real supplier or fleet APIs |
| Simulated vehicle movement along real OSRM routes | Real GPS hardware |
| 6 agents (5 specialists + Commander) | Voice/SMS alerts, mobile app |
| Live map dashboard + agent activity feed | User login flows beyond a basic Supabase Auth gate |
| Auto re-routing when a risk zone appears on a route | Optimal multi-vehicle VRP solver (use greedy matching) |

## 3. Demo scenario (what judges will see)

1. **T+0**: Map loads: 6 suppliers, 8 vehicles (idle/moving), weather risk mostly low/medium.
2. **T+1**: User creates a relief request: *Varthur, 500 water kits + 200 medical kits, urgency: critical*.
3. **T+2**: Agents act with no clicks: Supply Agent picks suppliers, Fleet Agent picks vehicles, Route Agent plans a safe route, Order Coordinator dispatches.
4. **T+3**: User clicks **Simulate Flood**, which drops a severe risk zone on the active route (near Bellandur).
5. **T+4**: Weather Agent flags it, Route Agent rejects the old route, finds a detour, Commander logs "Re-routed due to flood at Bellandur", and the vehicle changes path live.
6. **T+5**: Delivery completes, inventory drops, and the activity feed shows full reasoning.

## 4. Data sources

| Need | Source | Endpoint |
|---|---|---|
| Weather | Open-Meteo (free, no key) | `https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lng}&current=precipitation,wind_gusts_10m&hourly=precipitation&forecast_hours=6&timezone=Asia%2FKolkata` |
| Routing | OSRM public demo | `https://router.project-osrm.org/route/v1/driving/{lng1},{lat1};{lng2},{lat2}?overview=full&geometries=geojson&alternatives=true` |
| Map tiles | OpenStreetMap via Leaflet | `https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png` |
| LLM | Gemini via `@google/genai` | model `gemini-2.5-flash` (fast, cheap) |
| Suppliers / vehicles / inventory | Seeded mock data | see `seed.sql` |

Note: OSRM's demo server is rate-limited. Cache route results and add a small fallback (straight-line distance with a warning flag) so the demo never crashes.

## 5. Deterministic logic (code, not LLM)

**Weather risk score** (sum of next 6 hours of precipitation, per monitored point):

| 6h rainfall | Risk |
|---|---|
| < 5 mm | low |
| 5–15 mm | medium |
| 15–30 mm | high |
| > 30 mm | severe |

Wind gust > 60 km/h bumps the risk up one level.

**Risk zone** = `{ lat, lng, radius_km, severity }`. Default radius: medium 1 km, high 2 km, severe 3 km.

**Route is unsafe** if any point of the route geometry is within a `high` or `severe` zone's radius (haversine distance check).

**Vehicle matching** (greedy): nearest idle vehicle to the chosen supplier that has enough capacity; split across vehicles if needed.

**Supplier selection**: sort suppliers by (has stock) then (distance to the request), and fill the order from the nearest until it is complete.

**Simulation tick**: every 1 s, move each en-route vehicle along its route polyline by `speed_kmph * time_scale` (use `time_scale = 30` so a 40-minute trip takes about 80 s in the demo).

## 6. Where the LLM (Gemini) is used
- Commander: prioritising multiple requests by urgency, resolving conflicts, writing a plain-English reasoning for each decision
- Order Coordinator: summarising the dispatch decision
- Route Planner: explaining why a route was chosen/rejected
- Fallback if Gemini fails: rule-based decision plus a template explanation (marked `source: "fallback"` in logs)

## 7. Agent contracts (Zod sketches)

```js
import { z } from "zod";

export const RiskZone = z.object({
  id: z.string(),
  lat: z.number(), lng: z.number(),
  radius_km: z.number().positive(),
  severity: z.enum(["low", "medium", "high", "severe"]),
  source: z.enum(["weather", "simulated"]),
});

export const ReliefRequest = z.object({
  id: z.string(),
  region_id: z.string(),
  items: z.array(z.object({ item: z.string(), qty: z.number().int().positive() })),
  urgency: z.enum(["low", "medium", "high", "critical"]),
});

export const SupplyPlan = z.object({
  allocations: z.array(z.object({
    supplier_id: z.string(), item: z.string(), qty: z.number().int(),
  })),
  shortfall: z.array(z.object({ item: z.string(), qty: z.number().int() })),
});

export const RoutePlan = z.object({
  vehicle_id: z.string(),
  from_supplier_id: z.string(),
  to_region_id: z.string(),
  distance_km: z.number(), eta_min: z.number(),
  geometry: z.array(z.tuple([z.number(), z.number()])), // [lng, lat]
  avoided_zone_ids: z.array(z.string()),
  safe: z.boolean(),
  reasoning: z.string(),
});

export const AgentLog = z.object({
  agent: z.enum(["weather","fleet","supply","route","order","commander"]),
  event: z.string(),
  reasoning: z.string(),
  source: z.enum(["llm", "rules", "fallback"]),
  created_at: z.string(),
});
```

## 8. Success criteria (definition of done)
- [ ] Map shows risk zones, suppliers, moving vehicles
- [ ] Creating a relief request triggers a full automatic dispatch
- [ ] "Simulate Flood" on an active route causes a visible re-route with a logged reason
- [ ] Every agent decision appears in the activity feed
- [ ] App survives Gemini or OSRM failure with fallbacks
- [ ] README + demo script + architecture diagram included
