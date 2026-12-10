import { AGENT_NAMES } from './agentContracts.js';

export function createAgent(agent, eventBus) {
  if (!AGENT_NAMES.includes(agent)) {
    throw new Error(`Unknown ReliefSwarm agent: ${agent}`);
  }

  return {
    name: agent,
    log({ event, reasoning, source }) {
      return eventBus.publish({
        agent,
        event,
        reasoning,
        source,
        created_at: new Date().toISOString(),
      });
    },
  };
}
