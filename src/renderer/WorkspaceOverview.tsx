import type { useHelloM1 } from './HelloM1Panel';
import { reviewerNames, type useVisitPractice } from './VisitPracticePanel';
import { TeamDrawer } from './TeamDrawer';
import { useTeamRoster } from './TeamJoinControls';
import { WorkspaceJump } from './WorkspaceJump';
import { WorkspacePreviewDialog } from './WorkspacePreviewDialog';
import { getWorkspaceStatus, workspaceInboxTarget } from './workspace-status';
import studioArtwork from './workspace-studio.webp?inline';
import './workspace-overview.css';

type Practice = ReturnType<typeof useVisitPractice>;
type WorkspaceStatus = ReturnType<typeof getWorkspaceStatus>;
type InboxItem = WorkspaceStatus['inbox'][number];

function InboxAction({ item, practice }: { readonly item: InboxItem; readonly practice: Practice }) {
  const id = workspaceInboxTarget(item, 'action');
  switch (item.action) {
    case 'waiting':
      return null;
    case 'view-visit':
    case 'view-handoff':
      return <WorkspaceJump id={id} target={item.station.heading}>
        {item.action === 'view-visit' ? 'View Visit preferences' : 'View Hello! handoff'} <span aria-hidden="true">↘</span>
      </WorkspaceJump>;
    case 'check-practice':
      return <button id={id} type="button" onClick={practice.checkStatus}>Check status</button>;
    case 'resume':
    case 'acknowledge': {
      const action = item.action;
      const isReceipt = action === 'acknowledge';
      return <>
        {isReceipt && <ul className="workspace-receipt-findings" aria-label="Findings to acknowledge">
          {practice.pendingFindings.map(finding => (
            <li key={finding.deliveryId}>
              <strong>{reviewerNames[finding.task]}</strong>
              <p>{finding.note}</p>
            </li>
          ))}
        </ul>}
        <button id={id} className="primary" type="button"
          disabled={!!practice.pending || (isReceipt && practice.pendingFindings.length !== 2)}
          onClick={() => void practice.act(action)}>
          {isReceipt ? 'Confirm receipt of 2 findings' : 'Resume review'}
        </button>
      </>;
    }
  }
}

function PracticeControls({ practice }: { readonly practice: Practice }) {
  const { view, error, pending, act } = practice;
  const canStart = view?.canStart && !error;
  return (
    <div className="workspace-practice-controls">
      <div>
        <strong>Visit preferences</strong>
        <p>{view?.active ? view.status : 'Offline practice'}</p>
      </div>
      {canStart && <button className="primary" type="button" disabled={!!pending}
        onClick={() => void act('start')}>{view.phase === 'idle' ? 'Run review' : 'New rehearsal'}</button>}
      {view?.canStop && <button className="workspace-stop" type="button" disabled={pending === 'stop'}
        onClick={() => void act('stop')}>Stop session</button>}
    </div>
  );
}

export function WorkspaceOverview({ practice, hello }: {
  readonly practice: Practice;
  readonly hello: ReturnType<typeof useHelloM1>;
}) {
  const team = useTeamRoster();
  const workspace = getWorkspaceStatus({
    visit: practice.view, visitPending: practice.pending, visitError: practice.error,
    m1: hello.view, m1Busy: hello.busy, m1Error: !!hello.error, now: Date.now(),
  });
  const { inbox, readiness } = workspace;
  const checking = !practice.view || !hello.view || hello.busy;

  return (
    <section className="workspace-overview" aria-labelledby="workspace-title">
      <header className="workspace-overview-heading">
        <h2 id="workspace-title">Workspace</h2>
        <div className="workspace-view-actions">
          <WorkspacePreviewDialog workspace={workspace} team={team} />
          <TeamDrawer workspace={workspace} team={team} visit={practice.error ? undefined : practice.view}
            hello={hello.error || hello.busy ? undefined : hello.view} />
        </div>
      </header>
      <div className="workspace-overview-grid">
        <div className="workspace-studio">
          <img src={studioArtwork} width="1344" height="896" alt="" />
          {readiness.map(({ station, title }) => {
            const { attention, target } = workspace.tasks[station.id];
            return (
              <WorkspaceJump className="workspace-station" key={station.id} data-station={station.id}
                data-attention={!!attention} target={attention ? target : `mac-${station.id}`}
                aria-label={`${station.place} · ${station.machine} · ${attention ?? title}`}>
                <span className="workspace-station-light" aria-hidden="true" />
                <span>{station.place}
                  <small>{attention ?? `${station.machine} · ${station.role}`}
                    {attention && <span aria-hidden="true"> ↗</span>}
                  </small>
                </span>
              </WorkspaceJump>
            );
          })}
        </div>
        <section className="workspace-inbox" aria-labelledby="workspace-inbox-title">
          <header>
            <h3 id="workspace-inbox-title" tabIndex={-1}>Needs you</h3>
            <span className="workspace-count" data-pending={inbox.length > 0} role="status">
              {inbox.length}<span className="workspace-sr-only"> {inbox.length === 1 ? 'item needs attention' : 'items need attention'}</span>
            </span>
          </header>
          {inbox.length === 0 ? (
            <div className="workspace-inbox-empty">
              <span aria-hidden="true">{checking ? '·' : '✓'}</span>
              <strong>{checking ? 'Checking the workspace…' : 'You’re all caught up'}</strong>
              <p>{checking ? 'Reading the latest status on this Mac.' :
                'Approvals, paused reviews and findings to confirm appear here.'}</p>
            </div>
          ) : (
            <ul className="workspace-inbox-items">
              {inbox.map(item => (
                <li key={item.id} data-inbox-item={item.id}>
                  <span className="workspace-item-device">{item.station.machine}</span>
                  <div>
                    <h4 id={workspaceInboxTarget(item, 'title')} tabIndex={-1}>{item.title}</h4>
                    <p>{item.detail}</p>
                    <InboxAction item={item} practice={practice} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          <PracticeControls practice={practice} />
        </section>
      </div>
      <section className="workspace-readiness" aria-labelledby="mac-readiness-title">
        <h3 id="mac-readiness-title">Mac readiness</h3>
        <div className="workspace-readiness-grid">
          {readiness.map(({ station, tone, title, detail }) => (
            <article className="workspace-mac" key={station.id} data-station={station.id} data-tone={tone}
              aria-labelledby={`mac-${station.id}`}>
              <span className="workspace-mac-mini" aria-hidden="true" />
              <div>
                <h4 id={`mac-${station.id}`} tabIndex={-1}>{station.machine} <span>· {station.role}</span></h4>
                <p className="workspace-mac-state"><span aria-hidden="true" />{title}</p>
                <p className="workspace-mac-detail">{detail}</p>
                <WorkspaceJump target={station.heading}>
                  {station.id === 'local-lead' ? 'Visit preferences' : 'Hello! handoff'} <span aria-hidden="true">↘</span>
                </WorkspaceJump>
              </div>
            </article>
          ))}
        </div>
      </section>
    </section>
  );
}
