# ReliefSwarm

ReliefSwarm addresses the coordination delays that can cost lives during floods: responders need to know where risk is rising, what supplies are available, and which routes remain safe while requests and vehicles are changing. It is a Bengaluru-focused relief operations demo that combines weather monitoring, seeded supplier and fleet data, deterministic allocation and route-safety rules, and a live map so an incoming request can be planned and dispatched automatically and an active order can be re-routed when a flood zone affects its route.

The displayed application name is `ReliefSwarm`, the `APP_NAME` value in [`server/config.js`](server/config.js).

## Key features

- **Autonomous dispatch:** new requests flow through prioritization, supply allocation, vehicle matching, route planning, and order dispatch.
- **Safe-route planning:** OSRM alternatives are checked against active high and severe risk zones; detour waypoints are tried when needed.
- **Live flood re-routing:** simulate a flood on an active route and watch affected orders receive a safe replacement route or be held if none is available.
- **Six collaborating agents:** Weather Monitor, Fleet Tracker, Supply Inventory, Route Planner, Order Coordinator, and Commander coordinate through a shared event bus.
- **Live dashboard:** a Leaflet map, fleet and risk overlays, orders and inventory panels, agent activity, and Server-Sent Events (SSE).
- **Deterministic decisions with LLM explanations:** Gemini can prioritize pending requests and explain decisions, but rules determine allocations, routing safety, and dispatch. Template/rule-based fallbacks keep the system operational without Gemini.

## Architecture

```mermaid
flowchart LR
  UI[React dashboard<br/>Vite + Leaflet]
  API[Express API<br/>REST + SSE]
  BUS[Agent event bus]
  DB[(Supabase<br/>PostgreSQL)]
  WEATHER[Weather Monitor]
  FLEET[Fleet Tracker]
  SUPPLY[Supply Inventory]
  ROUTE[Route Planner]
  ORDER[Order Coordinator]
  COMMANDER[Commander]
  OPEN[Open-Meteo]
  OSRM[OSRM]
  GEMINI[Gemini<br/>optional]

  UI <-->|REST via Vite proxy<br/>EventSource / SSE| API
  API <-->|commands and domain events| BUS
  BUS <-->|events| WEATHER
  BUS <-->|events| FLEET
  BUS <-->|events| SUPPLY
  BUS <-->|events| ROUTE
  BUS <-->|events| ORDER
  BUS <-->|events| COMMANDER

  WEATHER <--> DB
  FLEET <--> DB
  SUPPLY <--> DB
  ROUTE <--> DB
  ORDER <--> DB
  COMMANDER <--> DB

  WEATHER -->|forecasts| OPEN
  ROUTE -->|route alternatives| OSRM
  COMMANDER -. prioritization and explanation .-> GEMINI
  ROUTE -. explanation .-> GEMINI
  ORDER -. dispatch summary .-> GEMINI
```

The editable Mermaid sources are [`docs/architecture.mmd`](docs/architecture.mmd) and [`docs/demo-flow.mmd`](docs/demo-flow.mmd).

## Demo flow

```mermaid
sequenceDiagram
  actor Operator
  participant UI as React dashboard
  participant API as Express API
  participant DB as Supabase
  participant Bus as Agent event bus
  participant Commander
  participant Supply as Supply Inventory
  participant Route as Route Planner
  participant Order as Order Coordinator
  participant OSRM

  Operator->>UI: Click Run Demo
  UI->>API: POST /api/relief-requests (Varthur, critical)
  API->>DB: Save request
  API->>Bus: relief_request_created
  Bus->>Commander: Process pending requests
  Commander->>Supply: Allocate requested items
  Supply->>DB: Read suppliers and inventory
  Supply-->>Commander: SupplyPlan (allocations and shortfall)
  Commander->>Order: Match idle vehicles and plan shipments
  Commander->>Route: Plan each candidate route
  Route->>OSRM: Request route alternatives
  OSRM-->>Route: Route geometries and durations
  Route-->>Commander: Validated safe RoutePlan
  Commander->>Order: Dispatch planned shipments
  Order->>DB: Activate orders, vehicles, and request
  Order-->>UI: Live order and vehicle events over SSE

  Operator->>UI: Click Simulate Flood (Run Demo does this automatically)
  UI->>API: POST /api/simulate/flood
  API->>DB: Upsert Z_SIM1 on an active route and log as weather
  API->>Bus: risk_zone_changed (simulated weather risk)
  Bus->>Commander: Check affected active routes
  Commander->>Order: Re-plan affected order
  Order->>Route: Find a safe replacement route
  Route->>OSRM: Request waypoint detour candidates
  OSRM-->>Route: Candidate route geometries
  Route-->>Order: Fastest safe replacement route
  Order->>DB: Save replacement route
  Order-->>UI: order_updated and agent_log over SSE
  UI-->>Operator: Flash route and show reroute toast
```

## Agents

All agent inputs and outputs are validated with Zod schemas. The table describes the primary contract; event-triggered calls and optional fields are noted where relevant.

| Agent | Responsibility | Inputs | Outputs | Uses LLM? |
|---|---|---|---|---|
| Weather Monitor | Poll Open-Meteo for each region, score six-hour rainfall and wind, and create/update weather risk zones. | Empty poll input; reads regions and existing zones. | Validated risk zones and per-region polling failures; emits `risk_zone_changed` when a zone changes. | No |
| Fleet Tracker | Read vehicle status and advance en-route vehicles along their order geometry on simulation ticks. | Empty tick input; reads vehicles and active orders. | Updated vehicle list and number moved; emits vehicle and delivery events. | No |
| Supply Inventory | Allocate stocked items from suppliers near the requested region without deducting stock during planning. | A validated `ReliefRequest`. | `SupplyPlan`: supplier allocations and any item shortfall. | No |
| Route Planner | Request OSRM alternatives, reject routes entering high/severe zones, and try waypoint detours. | Vehicle, supplier, destination region, and optional current origin. | `RoutePlan`: geometry, ETA, safety, avoided zone IDs, and reasoning. | Optional: explanation only |
| Order Coordinator | Match idle vehicles to shipment candidates, create and dispatch orders, reserve inventory, and re-route affected active orders. | Request ID, optional supply plan, planned shipments, and notes. | Dispatch status, orders, supply plan, and notes; emits order/request/vehicle updates. | Optional: dispatch summary |
| Commander | Prioritize pending requests and orchestrate the Supply → Route → Order pipeline; revisit queued work when resources become available. | Event trigger (request, risk-zone, vehicle, or order update); loads pending requests. | Priorities, processed request statuses, and queued state. | Optional: prioritization and explanations |

Gemini never decides whether a route is safe or changes deterministic supply and dispatch rules. When Gemini is unavailable, rule-based prioritization and template explanations are used and logged with a fallback source.

## Technology stack

- **Backend:** Node.js, Express, Zod, Supabase JavaScript client, Server-Sent Events.
- **Frontend:** React, Vite, Tailwind CSS, Leaflet, and React-Leaflet.
- **Database:** Supabase PostgreSQL with the schema and seed data in `seed.sql`.
- **External services:** Open-Meteo for weather, public OSRM for routing, OpenStreetMap tiles for the map, and optional Gemini (`gemini-2.5-flash`) for language tasks.

## Project structure

```text
.
├── client/
│   ├── src/
│   │   ├── components/       # Dashboard, map, sidebar, request modal, toasts
│   │   ├── hooks/            # Live snapshot and SSE state
│   │   ├── lib/              # API helper
│   │   ├── App.jsx
│   │   └── main.jsx
│   ├── vite.config.js         # /api proxy to Express
│   └── package.json
├── docs/
│   ├── architecture.mmd
│   └── demo-flow.mmd
├── server/
│   ├── agents/                # Six agents, contracts, event bus, and tests
│   ├── services/              # Gemini and SSE services
│   ├── app.js                 # REST and SSE endpoints
│   ├── config.js              # APP_NAME and server environment configuration
│   └── index.js               # API and simulation startup
├── .env.example
├── DEMO.md
├── README.md
├── SCOPE.md
├── package.json
└── seed.sql
```

## Setup

These steps are for a fresh checkout and a fresh Supabase project. Do not run `seed.sql` again against a database that is already seeded; the application does not create or migrate database tables.

1. Clone the repository and install dependencies:

   ```sh
   git clone <repository-url> ReliefSwarm
   cd ReliefSwarm
   npm install
   npm --prefix client install
   ```

2. Create a Supabase project. In its SQL Editor, run `seed.sql` once to create and seed the required tables.

3. Copy the example environment file and fill in the values:

   ```powershell
   Copy-Item .env.example .env
   ```

   On macOS/Linux, use `cp .env.example .env`. Set:

   | Variable | Purpose |
   |---|---|
   | `SUPABASE_URL` | Supabase project URL. |
   | `SUPABASE_PUBLISHABLE_KEY` | Supabase publishable key; the browser currently talks to Express and does not use this key directly. |
   | `SUPABASE_SECRET_KEY` | Server-only Supabase key used by Express. Never expose it through a `VITE_` variable or client code. |
   | `GEMINI_API_KEY` | Optional Gemini key for prioritization and explanations. Leave empty to use deterministic rules and fallback explanations. |

4. Start the API and dashboard together:

   ```sh
   npm run dev:all
   ```

   Open `http://localhost:5173`. The Express API listens on `http://localhost:3000`; Vite proxies `/api` requests to it. Check `GET /api/health` and `GET /api/health/supabase` if you need to verify service connectivity.

## API

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | API health check. |
| `GET` | `/api/health/supabase` | Check Supabase connectivity. |
| `GET` | `/api/agents` | List the six registered agents. |
| `GET` | `/api/state` | Initial dashboard snapshot: app name, regions, suppliers, inventory, vehicles, active risk zones, requests, orders, and the last 50 agent logs. |
| `GET` | `/api/stream` | SSE stream for `agent_log`, `vehicle_updated`, `risk_zone_changed`, `order_updated`, and `request_updated`. |
| `POST` | `/api/relief-requests` | Validate and create a request, then emit `relief_request_created`. Required fields: `region_id`, `items`, and `urgency`. |
| `GET` | `/api/orders` | List orders. |
| `GET` | `/api/risk-zones` | List active risk zones. |
| `GET` | `/api/vehicles` | List vehicles and current status. |
| `GET` | `/api/agent-logs` | List the latest agent logs (up to 100). |
| `POST` | `/api/simulate/flood` | Add or replace the severe simulated zone on an active route; optional body: `{"order_id":"…"}`. |
| `POST` | `/api/simulate/reset` | Fully reset demo data to seeded inventory and vehicle values, delete demo requests/orders, remove `Z_SIM1`, clear route cache, and keep agent logs. Emits state-change events for connected dashboards. |

Example request:

```json
{
  "region_id": "R2",
  "items": [
    { "item": "water_kits", "qty": 500 },
    { "item": "medical_kits", "qty": 200 }
  ],
  "urgency": "critical"
}
```

## Reliability and fallbacks

- Every agent validates its output against a Zod contract before returning or publishing it.
- Gemini structured generation has an eight-second timeout, retries once, validates JSON with Zod, and reports typed failures. Callers use deterministic rules or template explanations when generation fails.
- Operational decisions remain deterministic even when Gemini is configured: Gemini is used for request prioritization and plain-English explanations, not risk thresholds, inventory allocation, route safety, or dispatch.
- OSRM route responses are cached. If routing fails, the planner logs a warning and returns a straight-line estimate flagged `safe: false`; an unsafe or unverified route is not dispatched. If normal alternatives intersect a risk zone, waypoint detours are requested. Orders are held and marked delayed if no safe route is found.
- Reset pauses dispatch and fleet movement while it restores seeded values, then clears the route cache and sends a state-reset event so connected dashboards reload the snapshot.
- **The system works without `GEMINI_API_KEY`.** Gemini-dependent explanations and prioritization fall back to rules/templates.
- Fleet movement and weather polling run in the Express process. The in-memory event bus and public OSRM demo service are intended for a single-instance demonstration, not production-scale deployment.

## Tests and checks

Run the backend unit and integration tests:

```sh
npm test
```

Build and lint the client:

```sh
npm --prefix client run build
npm --prefix client run lint
```

The tests cover agent contracts and event delivery, Gemini validation/fallback behavior, weather risk thresholds, supplier selection, route safety and detour waypoints, fleet movement/dispatch timing, and SSE events.

## Limitations and future work

- Replace seeded supplier and simulated fleet records with real supplier, dispatch, and GPS integrations.
- Add satellite imagery, flood gauges, or other trusted live flood data.
- Improve greedy vehicle matching with multi-vehicle route and capacity optimization.
- Add SMS/WhatsApp notifications and delivery updates.
- Add authentication, authorization, and appropriately scoped Supabase Row Level Security policies before exposing the service beyond a trusted demo environment.
- Replace public-demo service dependencies (including OSRM) with production capacity, monitoring, and rate-limit handling.
