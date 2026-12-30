import { join } from 'node:path';
import { isTeamRoleId, teamRoles, type TeamRoleId, type TeamRoster } from '../../contracts/team-roster';
import { openJournal } from '../tagged-handoff/relay-journal.mjs';

function decode(state: unknown): TeamRoster {
  if (state === null) return { version: 1, members: [] };
  if (typeof state !== 'object' || !('version' in state) || state.version !== 1 ||
      !('members' in state) || !Array.isArray(state.members) || state.members.length > Object.keys(teamRoles).length ||
      Object.keys(state).length !== 2 || new Set(state.members).size !== state.members.length) {
    throw new Error('Invalid saved Team roster');
  }
  const members = state.members.map((id: unknown) => {
    if (!isTeamRoleId(id)) throw new Error('Unknown role in saved Team roster');
    return id;
  });
  return { version: 1, members };
}

export function openTeamRoster(userData: string) {
  // Demo preview entries were never approved. This roster starts from its own journal.
  const journal = openJournal(join(userData, 'team-roster', 'roster.sqlite'));

  function read() {
    const { revision, state } = journal.read();
    return { revision, roster: decode(state) };
  }

  return {
    read,
    saveApprovedJoin(id: TeamRoleId, approvedRevision: number): TeamRoster {
      const { revision, roster } = read();
      if (roster.members.includes(id)) return roster;
      if (revision !== approvedRevision) throw new Error('Team changed during approval');
      const next: TeamRoster = { version: 1, members: [...roster.members, id] };
      journal.append(revision, next);
      return next;
    },
    close: () => journal.close(),
  };
}
