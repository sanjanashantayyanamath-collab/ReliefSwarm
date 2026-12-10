import { AgentLogSchema } from './agentContracts.js';
import { agentEventBus } from './agentEventBus.js';
import { supabase } from '../supabase.js';

export async function writeAgentLog({
  db = supabase,
  eventBus = agentEventBus,
  agent,
  event,
  reasoning,
  source = 'rules',
}) {
  const log = AgentLogSchema.parse({
    agent,
    event,
    reasoning,
    source,
    created_at: new Date().toISOString(),
  });

  const { error } = await db.from('agent_logs').insert(log);
  if (error) {
    throw new Error(`Failed to write ${agent} agent log: ${error.message}`);
  }

  eventBus.publish(log);
  return log;
}
