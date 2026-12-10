import { EventEmitter } from 'node:events';
import { AgentLogSchema } from './agentContracts.js';

const AGENT_LOG_EVENT = 'agent.log';

export function createAgentEventBus() {
  const emitter = new EventEmitter();

  return {
    publish(log) {
      const validatedLog = AgentLogSchema.parse(log);
      emitter.emit(AGENT_LOG_EVENT, validatedLog);
      return validatedLog;
    },

    async emit(event, payload) {
      const listeners = emitter.listeners(event);
      return Promise.all(listeners.map((listener) => listener(payload)));
    },

    on(event, listener) {
      emitter.on(event, listener);
      return () => emitter.off(event, listener);
    },

    subscribe(listener) {
      emitter.on(AGENT_LOG_EVENT, listener);
      return () => emitter.off(AGENT_LOG_EVENT, listener);
    },
  };
}

export const agentEventBus = createAgentEventBus();
