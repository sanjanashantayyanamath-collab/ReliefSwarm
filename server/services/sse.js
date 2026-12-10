const STREAM_EVENTS = [
  'agent_log',
  'vehicle_updated',
  'risk_zone_changed',
  'order_updated',
  'request_updated',
  'state_reset',
];

export function createSseHandler(eventBus, { heartbeatMs = 20000 } = {}) {
  return (request, response) => {
    response.status(200);
    response.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    response.flushHeaders();

    const send = (event, payload) => {
      response.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };
    const unsubscribers = [
      eventBus.subscribe((log) => send('agent_log', log)),
      ...STREAM_EVENTS
        .filter((event) => event !== 'agent_log')
        .map((event) => eventBus.on(event, (payload) => send(event, payload))),
    ];
    const heartbeat = setInterval(() => {
      response.write(': keep-alive\n\n');
    }, heartbeatMs);

    const close = () => {
      clearInterval(heartbeat);
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
    };
    request.on('aborted', close);
    response.on('close', close);
  };
}
