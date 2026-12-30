import { join } from 'node:path';
import { demoAgentIds, type DemoAgentId, type WorkspacePreview } from '../../contracts/workspace-preview';
import { openJournal } from '../tagged-handoff/relay-journal.mjs';

function decode(state: unknown): WorkspacePreview {
  if (state === null) return { version: 1, agents: [] };
  if (typeof state !== 'object' || !('version' in state) || state.version !== 1 ||
      !('agents' in state) || !Array.isArray(state.agents) || state.agents.length > demoAgentIds.length ||
      Object.keys(state).length !== 2) {
    throw new Error('Invalid saved preview roster');
  }
  const agents = state.agents.map((agent: unknown, index: number) => {
    const id = demoAgentIds[index];
    if (!id || typeof agent !== 'object' || agent === null || Object.keys(agent).length !== 2 ||
        !('id' in agent) || agent.id !== id || !('connected' in agent) || typeof agent.connected !== 'boolean') {
      throw new Error('Invalid saved preview station');
    }
    return { id, connected: agent.connected };
  });
  return { version: 1, agents };
}

export function openWorkspacePreview(userData: string) {
  // This journal owns only the synthetic preview roster. It has no adapter or session authority.
  const journal = openJournal(join(userData, 'workspace-preview', 'roster.sqlite'));

  function update(change: (view: WorkspacePreview) => WorkspacePreview) {
    const { revision, state } = journal.read();
    const current = decode(state);
    const next = change(current);
    if (next !== current) journal.append(revision, next);
    return next;
  }

  return {
    getSnapshot: () => decode(journal.read().state),
    join: (id: DemoAgentId) => update(view =>
      id === demoAgentIds[view.agents.length]
        ? { version: 1, agents: [...view.agents, { id, connected: true }] }
        : view),
    setConnected: (id: DemoAgentId, connected: boolean) => update(view => {
      const existing = view.agents.find(agent => agent.id === id);
      if (!existing || existing.connected === connected) return view;
      return { version: 1, agents: view.agents.map(agent => agent.id === id ? { id, connected } : agent) };
    }),
    reset: () => update(view => view.agents.length ? { version: 1, agents: [] } : view),
    close: () => journal.close(),
  };
}
