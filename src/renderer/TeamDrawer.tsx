import { useRef, useState } from 'react';
import type { M1HelloView } from '../contracts/hello-review';
import type { VisitPracticeView } from '../contracts/visit-practice';
import { teamRoles, type TeamRoleId } from '../contracts/team-roster';
import type { getWorkspaceStatus } from './workspace-status';
import { TeamJoinControls, type useTeamRoster } from './TeamJoinControls';
import { WorkspaceJump } from './WorkspaceJump';
import './team-drawer.css';

type WorkspaceStatus = ReturnType<typeof getWorkspaceStatus>;
type StationId = WorkspaceStatus['readiness'][number]['station']['id'];

const filters = [
  { id: 'all', label: 'All agents' },
  { id: 'local-lead', label: 'M4 lead' },
  { id: 'gemma-reviewer', label: 'M1 reviewer' },
] as const;

export function TeamDrawer({ workspace, team, visit, hello }: {
  readonly workspace: WorkspaceStatus;
  readonly team: ReturnType<typeof useTeamRoster>;
  readonly visit: Pick<VisitPracticeView, 'phase' | 'status' | 'active' | 'tasks' | 'activity' | 'lastSavedReceipt'> | undefined;
  readonly hello: Pick<M1HelloView, 'status' | 'findings' | 'activity' | 'leadReportExamples' | 'previousLeadReport'> | undefined;
}) {
  const [filter, setFilter] = useState<StationId | TeamRoleId | 'all'>('all');
  const drawer = useRef<HTMLElement>(null);
  const members = workspace.readiness.filter(({ station }) => filter === 'all' || filter === station.id);
  const addedRoles = team.roster?.members ?? [];
  const receiptId = visit?.activity.find(item => item.kind === 'receipt')?.id;
  const priorReceipt = visit?.lastSavedReceipt && visit.lastSavedReceipt.id !== receiptId;

  return (
    <>
      <button className="team-trigger" type="button" popoverTarget="team-drawer">Open Team</button>
      <aside ref={drawer} id="team-drawer" className="team-drawer" popover="auto" aria-labelledby="team-title">
        <header className="team-drawer-header">
          <div>
            <h3 id="team-title">Team</h3>
            <p>Current work across your Macs</p>
          </div>
          <button type="button" className="team-close" popoverTarget="team-drawer" popoverTargetAction="hide"
            aria-label="Close Team"><span aria-hidden="true">×</span></button>
        </header>
        <div className="team-filters" role="group" aria-label="Show agents">
          {filters.map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>
          ))}
          {addedRoles.map(id => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>{teamRoles[id].name}</button>
          ))}
        </div>
        <TeamJoinControls team={team} />
        <div className="team-members">
          {members.map(({ station, title, detail, tone }) => {
            const local = station.id === 'local-lead';
            const activity = local ? visit?.activity : hello?.activity;
            const attention = workspace.inbox.find(item => item.station.id === station.id);
            const activityTone = local && visit?.phase === 'running' ? (visit.active ? 'working' : 'neutral') : tone;
            return (
              <section key={station.id} className="team-member" data-station={station.id}
                data-tone={attention ? 'attention' : activityTone}
                aria-labelledby={`team-${station.id}`}>
                <header>
                  <span className="team-device" aria-hidden="true">{station.machine}</span>
                  <div>
                    <h4 id={`team-${station.id}`}>{station.role}</h4>
                    <p>{station.machine} · {station.place}</p>
                  </div>
                </header>
                <div className="team-activity">
                  <h5>{local ? 'Visit preferences' : 'Hello! handoff'}</h5>
                  <p className="team-state">{local && visit ? visit.status : title}</p>
                  {local && visit && visit.phase !== 'idle' ? (
                    <dl className="team-tasks">
                      <div><dt>Baseline review</dt><dd>{visit.tasks.review}</dd></div>
                      <div><dt>Patch verification</dt><dd>{visit.tasks.test}</dd></div>
                    </dl>
                  ) : !(local && visit) && <p>{detail}</p>}
                  {!local && hello?.status === 'complete' && hello.findings !== undefined && (
                    <p>Saved report · {hello.findings} {hello.findings === 1 ? 'finding' : 'findings'}</p>
                  )}
                  {attention && <p className="team-attention">In Needs you · {attention.title}</p>}
                </div>
                {local && priorReceipt && (
                  <div className="team-history">
                    <WorkspaceJump target="visit-receipt" beforeJump={() => drawer.current?.hidePopover()}>
                      Last saved receipt
                    </WorkspaceJump>
                  </div>
                )}
                {local && (hello?.leadReportExamples || hello?.previousLeadReport) && (
                  <div className="team-history">
                    <WorkspaceJump target={hello.leadReportExamples ? 'hello-lead-report' : 'hello-previous-report'}
                      beforeJump={() => drawer.current?.hidePopover()}>
                      {hello.leadReportExamples ? 'View Hello! report' : 'Previous Hello! report'}
                    </WorkspaceJump>
                  </div>
                )}
                {activity === null && <p className="team-history">Saved activity unavailable</p>}
                {!!activity?.length && (
                  <div className="team-history">
                    <h5>Recent activity</h5>
                    <ol aria-label={`${station.role} journal activity`} aria-live="polite" aria-relevant="additions">
                      {activity.map(item => (
                        <li key={item.id} data-activity-id={item.id}>
                          {item.label}
                          {local && item.id === receiptId && <>
                            {' '}
                            <WorkspaceJump target="visit-receipt" beforeJump={() => drawer.current?.hidePopover()}>
                              View receipt
                            </WorkspaceJump>
                          </>}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </section>
            );
          })}
          {addedRoles.filter(id => filter === 'all' || filter === id).map(id => (
            <section key={id} className="team-member" data-station={id} aria-labelledby={`team-${id}`}>
              <h4 id={`team-${id}`}>{teamRoles[id].name}</h4>
              <p>{teamRoles[id].area} · Workspace only</p>
            </section>
          ))}
        </div>
      </aside>
    </>
  );
}
