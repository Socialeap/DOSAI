import { useRef, useState } from 'react';
import { demoAgentIds, type WorkspacePreview } from '../contracts/workspace-preview';
import { previewLayout, workAreas, type WorkAreaId } from './workspace-preview-layout';
import { WorkspaceScene } from './WorkspaceScene';
import type { getWorkspaceStatus } from './workspace-status';
import './workspace-preview.css';

type Readiness = ReturnType<typeof getWorkspaceStatus>['readiness'];

export function WorkspacePreviewDialog({ readiness }: { readonly readiness: Readiness }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const request = useRef(0);
  const [roster, setRoster] = useState<WorkspacePreview>();
  const [selected, setSelected] = useState<WorkAreaId>('local-lead');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const preview = window.dosai.workspacePreview;

  async function update(operation: () => Promise<WorkspacePreview>) {
    const ticket = ++request.current;
    setPending(true);
    setError(false);
    try {
      const next = await operation();
      if (request.current !== ticket) return;
      setRoster(next);
      setSelected(id => previewLayout(next).areas.includes(id) ? id : 'local-lead');
    } catch {
      if (request.current === ticket) setError(true);
    } finally {
      if (request.current === ticket) setPending(false);
    }
  }

  function open() {
    dialog.current?.showModal();
    dismiss.current?.focus();
    void update(preview.getSnapshot);
  }

  function close() {
    if (dialog.current?.open) return;
    request.current++;
    setRoster(undefined);
  }

  const layout = roster && previewLayout(roster);
  const nextAgent = roster && demoAgentIds[roster.agents.length];
  const selectedDemo = roster?.agents.find(agent => agent.id === selected);

  return (
    <>
      <button className="preview-trigger" type="button" aria-haspopup="dialog" onClick={open}>Preview 3D</button>
      <dialog ref={dialog} className="spatial-preview" aria-labelledby="preview-title"
        data-layout={layout?.size} onClose={close}>
        <header className="preview-header">
          <h3 id="preview-title">3D workspace</h3>
          <span>Offline preview</span>
          <button ref={dismiss} type="button" className="preview-close" aria-label="Close 3D workspace"
            onClick={() => dialog.current?.close()}><span aria-hidden="true">×</span></button>
        </header>
        {error && <div className="preview-notice" role="alert">
          <span>The saved preview could not be confirmed.</span>
          <button type="button" disabled={pending} onClick={() => void update(preview.getSnapshot)}>Check preview</button>
        </div>}
        {layout && roster ? (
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
                  const station = readiness.find(card => card.station.id === id);
                  const fixture = roster.agents.find(agent => agent.id === id);
                  return <li key={id} data-area={id} data-connected={fixture?.connected}>
                    <button type="button" aria-pressed={id === selected} onClick={() => setSelected(id)}>
                      <span className="preview-area-marker" aria-hidden="true" />
                      <span>{data.name}<small>{station?.title ?? (fixture?.connected ? 'Demo connected' : 'Demo disconnected')}</small></span>
                    </button>
                  </li>;
                })}
              </ul>
              <div className="preview-controls">
                <button className="preview-join" type="button" aria-disabled={!nextAgent || pending || error}
                  onClick={() => nextAgent && !pending && !error && void update(() => preview.join(nextAgent))}>Add demo agent</button>
                {selectedDemo && <button className="preview-presence" type="button" aria-disabled={pending || error}
                  onClick={() => !pending && !error &&
                    void update(() => preview.setConnected(selectedDemo.id, !selectedDemo.connected))}>
                  {selectedDemo.connected ? 'Disconnect' : 'Reconnect'} {workAreas[selectedDemo.id].name}
                </button>}
                {roster.agents.length > 0 && <button className="preview-reset" type="button"
                  disabled={pending || error} onClick={() => void update(preview.reset)}>Reset demo layout</button>}
              </div>
            </section>
          </div>
        ) : !error && <p className="preview-notice" role="status">Reading saved layout…</p>}
      </dialog>
    </>
  );
}
