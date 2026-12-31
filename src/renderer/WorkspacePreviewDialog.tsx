import { useRef, useState } from 'react';
import { TeamJoinControls, type useTeamRoster } from './TeamJoinControls';
import { previewLayout, workAreas, type WorkAreaId } from './workspace-preview-layout';
import { WorkspaceJump } from './WorkspaceJump';
import { WorkspaceScene } from './WorkspaceScene';
import type { getWorkspaceStatus } from './workspace-status';
import './workspace-preview.css';

type WorkspaceStatus = ReturnType<typeof getWorkspaceStatus>;

export function WorkspacePreviewDialog({ workspace, team }: {
  readonly workspace: WorkspaceStatus;
  readonly team: ReturnType<typeof useTeamRoster>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [selected, setSelected] = useState<WorkAreaId>('local-lead');
  const roster = team.roster;
  const layout = roster && previewLayout(roster);
  const station = workspace.readiness.find(card => card.station.id === selected)?.station;
  const task = station && workspace.tasks[station.id];

  function open() {
    dialog.current?.showModal();
    dismiss.current?.focus();
    setVisible(true);
  }

  return (
    <>
      <button className="preview-trigger" type="button" aria-haspopup="dialog" onClick={open}>Open 3D workspace</button>
      <dialog ref={dialog} className="spatial-preview" aria-labelledby="preview-title"
        data-layout={visible ? layout?.size : undefined} onClose={() => setVisible(false)}>
        <header className="preview-header">
          <h3 id="preview-title">3D workspace</h3>
          <span>Team roster</span>
          <button ref={dismiss} type="button" className="preview-close" aria-label="Close 3D workspace"
            onClick={() => dialog.current?.close()}><span aria-hidden="true">×</span></button>
        </header>
        {visible && layout && roster ? (
          <div className="preview-body">
            <WorkspaceScene roster={roster} selected={selected} onSelect={setSelected} />
            <section className="preview-inspector" aria-labelledby="preview-areas">
              <div className="preview-areas-heading">
                <h4 id="preview-areas">Work areas</h4>
                <span role="status">{layout.size} of 5</span>
              </div>
              <ul className="preview-area-list">
                {layout.areas.map(id => {
                  const data = workAreas[id];
                  const station = workspace.readiness.find(card => card.station.id === id);
                  return <li key={id} data-area={id}>
                    <button type="button" aria-pressed={id === selected} onClick={() => setSelected(id)}>
                      <span className="preview-area-marker" aria-hidden="true" />
                      <span>{data.name}<small>{station?.title ?? 'Workspace only'}</small></span>
                    </button>
                  </li>;
                })}
              </ul>
              {task && (
                <section className="preview-task" data-area-task={selected}>
                  <h5>{task.name}</h5>
                  <p className="preview-task-status" role="status">{task.status}</p>
                  {task.result && <p>{task.result}</p>}
                  {task.attention && task.attention !== task.status && <p>{task.attention}</p>}
                  <WorkspaceJump className="preview-task-link" beforeJump={() => dialog.current?.close()} target={task.target}>
                    {task.attention ? 'View action' : 'View task'} <span aria-hidden="true">↗</span>
                  </WorkspaceJump>
                </section>
              )}
              <TeamJoinControls team={team} />
            </section>
          </div>
        ) : visible && <div className="preview-notice"><TeamJoinControls team={team} /></div>}
      </dialog>
    </>
  );
}
