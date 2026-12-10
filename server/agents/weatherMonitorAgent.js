import { z } from 'zod';
import { agentEventBus } from './agentEventBus.js';
import { RiskZoneSchema } from './agentContracts.js';
import { writeAgentLog } from './agentLog.js';
import { haversineDistanceKm } from './geo.js';
import { supabase } from '../supabase.js';

const WeatherInputSchema = z.object({});
const WeatherOutputSchema = z.object({
  zones: z.array(RiskZoneSchema),
  failures: z.array(z.object({ region_id: z.string(), error: z.string() })),
});

const OpenMeteoResponseSchema = z.object({
  current: z.object({
    wind_gusts_10m: z.number(),
  }),
  hourly: z.object({
    precipitation: z.array(z.number()).min(6),
  }),
});

const severityOrder = ['low', 'medium', 'high', 'severe'];
const radiusBySeverity = {
  low: 1,
  medium: 1,
  high: 2,
  severe: 3,
};

export function scoreWeatherRisk(rainfallMm, windGustKmph) {
  let severity;

  if (rainfallMm < 5) {
    severity = 'low';
  } else if (rainfallMm < 15) {
    severity = 'medium';
  } else if (rainfallMm <= 30) {
    severity = 'high';
  } else {
    severity = 'severe';
  }

  if (windGustKmph > 60) {
    const currentIndex = severityOrder.indexOf(severity);
    severity = severityOrder[Math.min(currentIndex + 1, severityOrder.length - 1)];
  }

  return severity;
}

function findRegionZone(region, zones) {
  return zones.find((zone) => zone.id === `weather_${region.id}`)
    ?? zones.find((zone) => (
      haversineDistanceKm(region.lat, region.lng, zone.lat, zone.lng) <= 0.1
    ));
}

async function fetchWeather(region, fetchImpl) {
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.search = new URLSearchParams({
    latitude: String(region.lat),
    longitude: String(region.lng),
    current: 'precipitation,wind_gusts_10m',
    hourly: 'precipitation',
    forecast_hours: '6',
    timezone: 'Asia/Kolkata',
  }).toString();

  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`Open-Meteo returned HTTP ${response.status}`);
  }

  return OpenMeteoResponseSchema.parse(await response.json());
}

export function createWeatherMonitorAgent({
  db = supabase,
  eventBus = agentEventBus,
  fetchImpl = fetch,
} = {}) {
  return {
    async run(rawInput = {}) {
      WeatherInputSchema.parse(rawInput);
      const { data: regions, error: regionsError } = await db
        .from('regions')
        .select('id,name,lat,lng');
      if (regionsError) {
        throw new Error(`Weather agent could not read regions: ${regionsError.message}`);
      }

      const { data: existingZones, error: zonesError } = await db
        .from('risk_zones')
        .select('*')
        .eq('source', 'weather');
      if (zonesError) {
        throw new Error(`Weather agent could not read risk zones: ${zonesError.message}`);
      }

      const zones = [];
      const failures = [];
      const claimedZoneIds = new Set();

      for (const region of regions) {
        const matchingZone = findRegionZone(region, existingZones);
        const previousZone = matchingZone && !claimedZoneIds.has(matchingZone.id)
          ? matchingZone
          : null;

        try {
          const weather = await fetchWeather(region, fetchImpl);
          const rainfallMm = weather.hourly.precipitation.slice(0, 6)
            .reduce((total, amount) => total + amount, 0);
          const severity = scoreWeatherRisk(rainfallMm, weather.current.wind_gusts_10m);
          const zone = {
            id: previousZone?.id ?? `weather_${region.id}`,
            lat: region.lat,
            lng: region.lng,
            radius_km: radiusBySeverity[severity],
            severity,
            source: 'weather',
            active: true,
          };

          const { data: savedZone, error: saveError } = await db
            .from('risk_zones')
            .upsert(zone, { onConflict: 'id' })
            .select('*')
            .single();
          if (saveError) {
            throw new Error(`Could not save weather risk zone: ${saveError.message}`);
          }

          if (previousZone) {
            claimedZoneIds.add(previousZone.id);
          }

          const changed = !previousZone
            || !previousZone.active
            || previousZone.severity !== severity;
          await writeAgentLog({
            db,
            eventBus,
            agent: 'weather',
            event: changed ? 'risk_zone_changed' : 'risk_zone_unchanged',
            reasoning: `${region.name}: ${rainfallMm.toFixed(1)} mm forecast over 6 hours, `
              + `${weather.current.wind_gusts_10m} km/h wind gusts; risk is ${severity}.`,
            source: 'rules',
          });

          if (changed) {
            await eventBus.emit('risk_zone_changed', {
              zone: savedZone,
              previous: previousZone,
            });
          }

          zones.push(RiskZoneSchema.parse(savedZone));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          failures.push({ region_id: region.id, error: message });
          await writeAgentLog({
            db,
            eventBus,
            agent: 'weather',
            event: 'weather_poll_failed',
            reasoning: `${region.name}: ${message}`,
            source: 'fallback',
          });
        }
      }

      return WeatherOutputSchema.parse({ zones, failures });
    },
  };
}

export const weatherMonitorAgent = createWeatherMonitorAgent();

export function startWeatherMonitoring({
  intervalMs = 5 * 60 * 1000,
  agent = weatherMonitorAgent,
} = {}) {
  let running = false;
  const poll = async () => {
    if (running) {
      return;
    }

    running = true;
    try {
      const result = await agent.run({});
      if (result.failures.length > 0) {
        console.error('Weather polling had region failures:', result.failures);
      }
    } catch (error) {
      console.error('Weather polling failed:', error);
    } finally {
      running = false;
    }
  };

  void poll();
  const interval = setInterval(poll, intervalMs);
  return () => clearInterval(interval);
}
