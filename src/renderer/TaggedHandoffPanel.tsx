import { useEffect, useState } from 'react';

import type { TaggedHandoffView } from '../contracts/tagged-handoff';

function Rehearsal() {
  const [snapshot, setSnapshot] = useState<TaggedHandoffView>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await window.dosai.taggedHandoff.getSnapshot();
        if (mounted) setSnapshot(next);
      } catch {
        if (mounted) setError('The local rehearsal state could not be read.');
      } finally {
        if (mounted) timer = setTimeout(() => void refresh(), 350);
      }
    }
    void refresh();
    return () => { mounted = false; clearTimeout(timer); };
  }, []);

  async function begin() {
    setPending(true);
    setError('');
    try {
      if (snapshot?.canResume) await window.dosai.taggedHandoff.resume();
      else await window.dosai.taggedHandoff.start();
    } catch {
      setError('The local rehearsal could not start.');
    } finally {
      setPending(false);
    }
  }

  return (
    <div>
      <p className="hint">Synthetic handoff · Local only · $0</p>
      {snapshot && <p className="mono">{snapshot.handoffId}</p>}
      <div className="actions">
        <button className="primary" type="button" disabled={pending || !(snapshot?.canStart || snapshot?.canResume)}
          onClick={() => void begin()}>{snapshot?.canResume ? 'Resume rehearsal' : 'Run rehearsal'}</button>
        <button type="button" disabled={!snapshot?.canStop}
          onClick={() => void window.dosai.taggedHandoff.stop().catch(() => setError('The local rehearsal could not stop.'))}>
          Stop rehearsal
        </button>
      </div>
      <p role="status">{snapshot?.phase ?? 'Reading saved rehearsal'}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {snapshot?.result && (
        <article aria-labelledby="tagged-audit-heading">
          <h4 id="tagged-audit-heading">Saved audit result</h4>
          <p>{snapshot.result.batches} batches · {snapshot.result.rows} rows · {snapshot.result.unique_ids} unique IDs
            {' · Duplicate '}{snapshot.result.duplicates.join(', ')}</p>
        </article>
      )}
      {!!snapshot?.receipts.length && (
        <ol aria-label="Confirmed handoff receipts">
          {snapshot.receipts.map(receipt => <li key={receipt}>{receipt}</li>)}
        </ol>
      )}
    </div>
  );
}

export function TaggedHandoffPanel() {
  const [opened, setOpened] = useState(false);
  return (
    <details className="panel receipt handoff-entry" onToggle={event => setOpened(event.currentTarget.open)}>
      <summary>Dot–Muse offline rehearsal</summary>
      {opened && <Rehearsal />}
    </details>
  );
}
