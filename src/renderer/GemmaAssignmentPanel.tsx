import { useEffect, useState } from 'react';
import type { GemmaAssignmentState } from '../contracts/review-session';

export function GemmaAssignmentPanel() {
  const [saved, setSaved] = useState<GemmaAssignmentState | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const pending = saved?.status === 'awaiting-result' ? saved : null;
  const bridge = window.dosai.review;

  useEffect(() => {
    let current = true;
    void bridge.getGemmaAssignment().then((assignment) => {
      if (current) setSaved(assignment);
    }).catch(() => {
      if (current) setError('Could not read your saved Gemma assignment.');
    }).finally(() => {
      if (current) setBusy(false);
    });
    return () => { current = false; };
  }, [bridge]);

  async function run(operation: () => Promise<GemmaAssignmentState | null>) {
    setBusy(true);
    setError('');
    try {
      setSaved(await operation());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The Gemma assignment action failed.');
      const latest = await bridge.getGemmaAssignment().catch(() => undefined);
      if (latest !== undefined) setSaved(latest);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="receipt">
      <summary>Bounded Gemma assignment</summary>
      {!pending && saved?.status !== 'completed' && (
        <button type="button" disabled={busy} onClick={() => void run(bridge.issueGemmaAssignment)}>
          Issue Gemma assignment
        </button>
      )}
      {saved?.status === 'stopped' && <p>Assignment stopped.</p>}
      {pending && (
        <>
          <label>
            Assignment JSON for the M1
            <textarea className="mono" rows={6} value={JSON.stringify(pending.assignment, null, 2)}
              readOnly spellCheck={false} onFocus={(event) => event.currentTarget.select()} />
          </label>
          <p className="hint">Save as assignment.json in the private M1 pilot folder. A separate M1 approval is required to run it.</p>
          <button type="button" disabled={busy}
            onClick={() => void run(() => bridge.importGemmaAssignment(pending.assignment.assignmentSha256))}>
            Import assigned Gemma receipt
          </button>
          <button type="button"
            onClick={() => void run(() => bridge.stopGemmaAssignment(pending.assignment.assignmentSha256))}>
            Stop Gemma assignment
          </button>
        </>
      )}
      {saved?.status === 'completed' && (
        <>
          <p><strong>1 assigned coverage finding</strong> · Missing empty-input test.</p>
          <p className="hint">Assignment {saved.assignment.assignmentId} · Unsigned local receipt</p>
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </details>
  );
}
