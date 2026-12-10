import { app } from './app.js';
import { startFleetSimulation } from './agents/fleetTrackerAgent.js';
import { startWeatherMonitoring } from './agents/weatherMonitorAgent.js';

const port = Number(process.env.PORT) || 3000;
const stopFleetSimulation = startFleetSimulation();
const stopWeatherMonitoring = startWeatherMonitoring();

const server = app.listen(port, () => {
  console.log(`ReliefSwarm API listening on http://localhost:${port}`);
});

function stopServer() {
  stopFleetSimulation();
  stopWeatherMonitoring();
  server.close(() => process.exit(0));
}

process.once('SIGINT', stopServer);
process.once('SIGTERM', stopServer);
