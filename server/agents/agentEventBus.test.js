import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentEventBus } from './agentEventBus.js';
import { createAgent } from './createAgent.js';

test('agent logs are validated and delivered to subscribers', () => {
  const eventBus = createAgentEventBus();
  const received = [];
  eventBus.subscribe((log) => received.push(log));
  const supplyAgent = createAgent('supply', eventBus);

  const log = supplyAgent.log({
    event: 'inventory checked',
    reasoning: 'Checking seeded supplier inventory.',
    source: 'rules',
  });

  assert.equal(received.length, 1);
  assert.deepEqual(received[0], log);
  assert.equal(log.agent, 'supply');
  assert.equal(typeof log.created_at, 'string');
});

test('agent event bus rejects invalid contracts', () => {
  const eventBus = createAgentEventBus();

  assert.throws(
    () => eventBus.publish({
      agent: 'dispatch',
      event: 'invalid agent',
      reasoning: '',
      source: 'rules',
      created_at: new Date().toISOString(),
    }),
    { name: 'ZodError' },
  );
});

test('agent subscriptions can be removed', () => {
  const eventBus = createAgentEventBus();
  let receivedCount = 0;
  const unsubscribe = eventBus.subscribe(() => {
    receivedCount += 1;
  });

  unsubscribe();
  eventBus.publish({
    agent: 'commander',
    event: 'prioritized requests',
    reasoning: 'Using the request urgency.',
    source: 'rules',
    created_at: new Date().toISOString(),
  });

  assert.equal(receivedCount, 0);
});
