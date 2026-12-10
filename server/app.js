import express from 'express';
import { randomUUID } from 'node:crypto';
import cors from 'cors';
import { z } from 'zod';
import { APP_NAME } from './config.js';
import { agentEventBus } from './agents/agentEventBus.js';
import {
  AGENT_NAMES,
  CreateReliefRequestSchema,
} from './agents/agentContracts.js';
import { writeAgentLog } from './agents/agentLog.js';
import { commanderAgent } from './agents/commander.js';
import {
  pauseFleetSimulation,
  resumeFleetSimulation,
} from './agents/fleetTrackerAgent.js';
import { pointHalfwayAlongRemainingRoute } from './agents/floodPlacement.js';
import { clearRouteCache } from './agents/routePlannerAgent.js';
import { createSseHandler } from './services/sse.js';
import { supabase } from './supabase.js';
import { createDemoResetService } from './demoReset.js';

export const app = express();

app.disable('x-powered-by');
app.use(cors({ origin: 'http://localhost:5173' }));
app.use(express.json());

commanderAgent.start();

const demoResetService = createDemoResetService({
  db: supabase,
  eventBus: agentEventBus,
  pauseRuntime: async () => {
    await commanderAgent.pauseForReset();
    try {
      await pauseFleetSimulation();
    } catch (error) {
      commanderAgent.resumeAfterReset();
      throw error;
    }
  },
  resumeRuntime: async () => {
    resumeFleetSimulation();
    commanderAgent.resumeAfterReset();
  },
  clearRouteCache,
  writeLog: (entry) => writeAgentLog({
    db: supabase,
    eventBus: agentEventBus,
    ...entry,
  }),
});

function sendDatabaseError(response, operation, error) {
  console.error(`${operation} failed:`, error.message);
  return response.status(500).json({
    error: operation,
    detail: error.message,
  });
}

app.get('/api/health', (_request, response) => {
  response.json({ status: 'ok', service: 'reliefswarm-api' });
});

app.get('/api/health/supabase', async (_request, response) => {
  const { error } = await supabase.from('regions').select('id').limit(1);

  if (error) {
    console.error('Supabase connection check failed:', error.message);
    return response.status(503).json({
      status: 'error',
      database: 'unavailable',
    });
  }

  return response.json({ status: 'ok', database: 'connected' });
});

app.get('/api/agents', (_request, response) => {
  response.json({ agents: AGENT_NAMES });
});

app.get('/api/stream', createSseHandler(agentEventBus));

app.get('/api/state', async (_request, response) => {
  const [
    regionsResult,
    suppliersResult,
    inventoryResult,
    vehiclesResult,
    riskZonesResult,
    requestsResult,
    ordersResult,
    logsResult,
  ] = await Promise.all([
    supabase.from('regions').select('*').order('name'),
    supabase.from('suppliers').select('*').order('name'),
    supabase.from('inventory').select('*').order('supplier_id'),
    supabase.from('vehicles').select('*').order('id'),
    supabase.from('risk_zones').select('*').eq('active', true).order('created_at', { ascending: false }),
    supabase.from('relief_requests').select('*').order('created_at', { ascending: false }),
    supabase.from('orders').select('*').order('created_at', { ascending: false }),
    supabase.from('agent_logs').select('*').order('created_at', { ascending: false }).limit(50),
  ]);
  const results = [
    ['regions', regionsResult],
    ['suppliers', suppliersResult],
    ['inventory', inventoryResult],
    ['vehicles', vehiclesResult],
    ['risk zones', riskZonesResult],
    ['relief requests', requestsResult],
    ['orders', ordersResult],
    ['agent logs', logsResult],
  ];
  const failedQuery = results.find(([, result]) => result.error);
  if (failedQuery) {
    return sendDatabaseError(
      response,
      `Could not build state snapshot (${failedQuery[0]})`,
      failedQuery[1].error,
    );
  }

  return response.json({
    app_name: APP_NAME,
    regions: regionsResult.data,
    suppliers: suppliersResult.data,
    inventory: inventoryResult.data,
    vehicles: vehiclesResult.data,
    risk_zones: riskZonesResult.data,
    requests: requestsResult.data,
    orders: ordersResult.data,
    agent_logs: logsResult.data,
  });
});

app.post('/api/relief-requests', async (request, response) => {
  if (demoResetService.isResetting()) {
    return response.status(503).json({ error: 'Demo reset is in progress; retry the request shortly.' });
  }

  const parsedRequest = CreateReliefRequestSchema.safeParse(request.body);
  if (!parsedRequest.success) {
    return response.status(400).json({
      error: 'Invalid relief request.',
      details: parsedRequest.error.issues,
    });
  }

  const reliefRequest = {
    id: randomUUID(),
    ...parsedRequest.data,
    status: 'pending',
  };
  const { data: createdRequest, error } = await supabase
    .from('relief_requests')
    .insert(reliefRequest)
    .select('*')
    .single();
  if (error) {
    return sendDatabaseError(response, 'Could not create relief request', error);
  }

  try {
    await agentEventBus.emit('request_updated', createdRequest);
    const [dispatch] = await agentEventBus.emit('relief_request_created', createdRequest);
    const { data: currentRequest, error: readError } = await supabase
      .from('relief_requests')
      .select('*')
      .eq('id', createdRequest.id)
      .single();
    if (readError) {
      return sendDatabaseError(response, 'Could not read relief request status', readError);
    }

    return response.status(201).json({ request: currentRequest, dispatch });
  } catch (dispatchError) {
    console.error('Relief request was created but dispatch failed:', dispatchError.message);
    return response.status(500).json({
      error: 'Relief request was created but dispatch failed',
      detail: dispatchError.message,
      request_id: createdRequest.id,
    });
  }
});

app.get('/api/orders', async (_request, response) => {
  const { data, error } = await supabase
    .from('orders')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) {
    return sendDatabaseError(response, 'Could not read orders', error);
  }
  return response.json({ orders: data });
});

app.get('/api/risk-zones', async (_request, response) => {
  const { data, error } = await supabase
    .from('risk_zones')
    .select('*')
    .eq('active', true)
    .order('created_at', { ascending: false });
  if (error) {
    return sendDatabaseError(response, 'Could not read risk zones', error);
  }
  return response.json({ risk_zones: data });
});

app.get('/api/vehicles', async (_request, response) => {
  const { data, error } = await supabase
    .from('vehicles')
    .select('*')
    .order('id');
  if (error) {
    return sendDatabaseError(response, 'Could not read vehicles', error);
  }
  return response.json({ vehicles: data });
});

app.get('/api/agent-logs', async (_request, response) => {
  const { data, error } = await supabase
    .from('agent_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) {
    return sendDatabaseError(response, 'Could not read agent logs', error);
  }
  return response.json({ agent_logs: data });
});

app.post('/api/simulate/flood', async (request, response) => {
  const parsedBody = z.object({ order_id: z.string().min(1).optional() })
    .strict()
    .safeParse(request.body ?? {});
  if (!parsedBody.success) {
    return response.status(400).json({
      error: 'Invalid flood simulation request.',
      details: parsedBody.error.issues,
    });
  }

  let orderQuery = supabase
    .from('orders')
    .select('id,vehicle_id,route,status')
    .in('status', ['created', 'dispatched'])
    .order('created_at', { ascending: false });
  if (parsedBody.data.order_id) {
    orderQuery = orderQuery.eq('id', parsedBody.data.order_id);
  }

  const { data: activeOrders, error: ordersError } = await orderQuery;
  if (ordersError) {
    return sendDatabaseError(response, 'Could not find an active route for flood simulation', ordersError);
  }
  if (parsedBody.data.order_id && activeOrders.length === 0) {
    return response.status(404).json({ error: 'The requested order is not active.' });
  }

  let placement = { lat: 12.93, lng: 77.69, order: null };
  for (const order of activeOrders) {
    if (!Array.isArray(order.route?.geometry)) continue;
    const { data: vehicle, error: vehicleError } = await supabase
      .from('vehicles')
      .select('id,lat,lng')
      .eq('id', order.vehicle_id)
      .maybeSingle();
    if (vehicleError) {
      return sendDatabaseError(response, 'Could not read vehicle for flood placement', vehicleError);
    }

    const point = pointHalfwayAlongRemainingRoute(order.route.geometry, vehicle);
    if (!point) continue;
    placement = { lat: point[1], lng: point[0], order };
    break;
  }

  const floodZone = {
    id: 'Z_SIM1',
    lat: placement.lat,
    lng: placement.lng,
    radius_km: 2,
    severity: 'severe',
    source: 'simulated',
    active: true,
  };
  const { data: existingZone, error: readError } = await supabase
    .from('risk_zones')
    .select('*')
    .eq('id', floodZone.id)
    .maybeSingle();
  if (readError) {
    return sendDatabaseError(response, 'Could not read simulated flood zone', readError);
  }

  const { data: zone, error } = await supabase
    .from('risk_zones')
    .upsert(floodZone, { onConflict: 'id' })
    .select('*')
    .single();
  if (error) {
    return sendDatabaseError(response, 'Could not simulate flood', error);
  }

  try {
    await writeAgentLog({
      db: supabase,
      eventBus: agentEventBus,
      agent: 'weather',
      event: 'simulated_flood',
      reasoning: placement.order
        ? `Placed Z_SIM1 on order ${placement.order.id}'s route about halfway ahead of vehicle ${placement.order.vehicle_id}.`
        : 'Inserted Z_SIM1 at the fixed Bellandur demo location because no active route was available.',
      source: 'rules',
    });

    await agentEventBus.emit('risk_zone_changed', { zone, previous: existingZone });

    return response.status(201).json({
      risk_zone: zone,
      placed_on_order_id: placement.order?.id ?? null,
    });
  } catch (simulationError) {
    return sendDatabaseError(response, 'Flood zone created but simulation processing failed', simulationError);
  }
});

app.post('/api/simulate/reset', async (_request, response) => {
  try {
    const result = await demoResetService.reset();
    return response.json(result);
  } catch (resetError) {
    return sendDatabaseError(response, 'Could not reset demo state', resetError);
  }
});
