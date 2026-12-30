import { useCallback, useEffect, useRef, useState } from 'react';
import { isTeamRoleId, teamRoles, type TeamRoleId, type TeamRoster } from '../contracts/team-roster';
import './team-join-controls.css';

export function useTeamRoster() {
  const [roster, setRoster] = useState<TeamRoster>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const inFlight = useRef(false);

  const update = useCallback(async (operation: () => Promise<TeamRoster>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(false);
    try {
      setRoster(await operation());
    } catch {
      setError(true);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }, []);
  const refresh = useCallback(() => void update(window.dosai.teamRoster.getSnapshot), [update]);
  useEffect(refresh, [refresh]);

  return { roster, pending, error, refresh, requestJoin: (id: TeamRoleId) =>
    void update(() => window.dosai.teamRoster.requestJoin(id)) };
}

export function TeamJoinControls({ team }: { readonly team: ReturnType<typeof useTeamRoster> }) {
  const [choice, setChoice] = useState<TeamRoleId>();
  if (team.error) return (
    <div className="team-join-controls" role="alert">
      <p>The Team roster could not be confirmed.</p>
      <button type="button" onClick={team.refresh} disabled={team.pending}>Check Team roster</button>
    </div>
  );
  if (!team.roster) return <p className="team-join-loading" role="status">Reading Team roster…</p>;

  const available = Object.keys(teamRoles).filter(isTeamRoleId).filter(id => !team.roster?.members.includes(id));
  const selected = choice && available.includes(choice) ? choice : available[0];
  return (
    <div className="team-join-controls">
      {selected ? (
        <>
          <label>Role to add
            <select value={selected} onChange={event => {
              if (isTeamRoleId(event.target.value)) setChoice(event.target.value);
            }} disabled={team.pending}>
              {available.map(id => <option key={id} value={id}>{teamRoles[id].name}</option>)}
            </select>
          </label>
          <button className="team-join" type="button" aria-disabled={team.pending}
            onClick={() => !team.pending && team.requestJoin(selected)}>Review Team join</button>
        </>
      ) : <p role="status">All five work areas are assigned.</p>}
    </div>
  );
}
