export const teamRoles = {
  researcher: { name: 'Research agent', area: 'Research study' },
  designer: { name: 'Design agent', area: 'Design bench' },
  planner: { name: 'Planning agent', area: 'Planning table' },
} as const;

export type TeamRoleId = keyof typeof teamRoles;

export interface TeamRoster {
  readonly version: 1;
  readonly members: readonly TeamRoleId[];
}

export interface TeamRosterBridge {
  getSnapshot(): Promise<TeamRoster>;
  requestJoin(id: TeamRoleId): Promise<TeamRoster>;
}

export function isTeamRoleId(value: unknown): value is TeamRoleId {
  return typeof value === 'string' && Object.hasOwn(teamRoles, value);
}
