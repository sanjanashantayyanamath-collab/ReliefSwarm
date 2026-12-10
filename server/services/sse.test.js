import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createAgentEventBus } from '../agents/agentEventBus.js';
import { createSseHandler } from './sse.js';

class MockResponse extends EventEmitter {
  constructor() {
    super();
    this.chunks = [];
  }

  status(code) {
    this.statusCode = code;
    return this;
  }

  set(headers) {
    this.headers = headers;
    return this;
  }

  flushHeaders() {}

  write(chunk) {
    this.chunks.push(chunk);
    return true;
  }
}

test('SSE handler emits named domain events and agent logs', async () => {
  const eventBus = createAgentEventBus();
  const request = new EventEmitter();
  const response = new MockResponse();
  const handler = createSseHandler(eventBus, { heartbeatMs: 60000 });

  handler(request, response);
  const domainEvents = [
    ['vehicle_updated', { id: 'V1', status: 'en_route' }],
    ['risk_zone_changed', { zone: { id: 'Z1', severity: 'high' } }],
    ['order_updated', { id: 'O1', status: 'dispatched' }],
    ['request_updated', { id: 'R1', status: 'pending' }],
    ['state_reset', { reset: true }],
  ];
  for (const [event, payload] of domainEvents) {
    await eventBus.emit(event, payload);
  }
  eventBus.publish({
    agent: 'fleet',
    event: 'vehicle_updated',
    reasoning: 'Vehicle moved along its route.',
    source: 'rules',
    created_at: new Date().toISOString(),
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['Content-Type'], 'text/event-stream; charset=utf-8');
  for (const event of ['agent_log', ...domainEvents.map(([name]) => name)]) {
    assert.ok(response.chunks.some((chunk) => chunk.includes(`event: ${event}`)));
  }

  response.emit('close');
});
