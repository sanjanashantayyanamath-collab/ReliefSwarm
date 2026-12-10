# ReliefSwarm: three-minute demo

## Before the demo

- Start with `npm run dev:all`.
- Open `http://localhost:5173` and wait for the **Live** indicator.
- Use a seeded database with available stock and idle vehicles. `Run Demo` creates a request and dispatches orders. **Reset Demo** restores the seeded demo state between runs while retaining agent logs.

## Script

| Time | Click-by-click | What to say | What judges should notice |
|---|---|---|---|
| `0:00–0:25` | Open the dashboard. Wait for **Live** and let the Bengaluru map load. Point to a supplier, vehicle, and risk zone. | “ReliefSwarm brings the response picture together: affected regions, stock locations, fleet positions, and changing weather risk.” | The title comes from server configuration. The map and activity panels load from the initial API snapshot and stay live over SSE. |
| `0:25–0:40` | Click **Run Demo** once. Do not submit a separate request; the demo button runs the Varthur scenario automatically. | “I’m submitting a critical Varthur request for 500 water kits and 200 medical kits. The system will choose how to fulfill it.” | The request is created with no manual supplier, vehicle, or route assignment. The button waits for dispatch before simulating the flood. |
| `0:40–1:15` | Watch the **Requests**, **Orders**, and map panels while the demo runs. | “The Commander prioritizes the request, Supply allocates available stock, and the dispatch pipeline matches vehicles and checks candidate routes.” | Orders show supplier-to-region assignments and vehicles. The selected routes avoid active high and severe risk zones. |
| `1:15–1:50` | Keep the map visible as the demo triggers the flood. Watch for the route flash and **Re-routed due to …** toast. | “A severe zone is placed on an active route. The system checks the affected route and looks for a safe alternative instead of continuing through the new risk.” | The flood zone is placed ahead of the vehicle on its remaining route. The previous unsafe route is rejected; OSRM waypoint detours are checked and the fastest safe candidate is saved. |
| `1:50–2:30` | Click the **Activity** tab in the right sidebar. Find the `order_rerouted` entry, then click **Orders** and **Inventory**. | “The feed records each agent’s decision and whether it came from rules, Gemini, or a fallback. Gemini can explain decisions, but it does not decide route safety or dispatch.” | A reroute log and the matching toast are visible. Orders and inventory reflect the dispatched plan; vehicles continue moving along their updated routes. |
| `2:30–3:00` | Click **Reset Demo**. Wait for the success toast and restored map, then finish on the Activity tab. | “Reset Demo removes the simulated flood, deletes demo requests and orders, restores seeded stock and vehicle positions, and clears cached routes. Agent logs remain as audit history.” | The dashboard refreshes from the reset event. Seeded suppliers, baseline risk data, and agent logs remain intact; the UI is ready to run the scenario again. |

## Presenter notes

- If the stream disconnects, wait for the indicator to reconnect; the dashboard refreshes its snapshot after reconnecting.
- The standalone **Simulate Flood** button can also be used after an active order exists. **Run Demo** is the most reliable single-click path because it waits for dispatch before triggering the flood.
- A reroute is only possible when a safe path can be found. If every candidate is unsafe or OSRM is unavailable, the order is held and marked delayed rather than sent through an unverified route.
- Click **Reset Demo** before repeating the scenario. It is safe to click more than once. Do not rerun `seed.sql` against a database that already contains these tables.
