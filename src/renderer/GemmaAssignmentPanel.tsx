import { useEffect, useState } from 'react';
import type { GemmaAssignmentState } from '../contracts/review-session';

export function GemmaAssignmentPanel() {
  const [saved, setSaved] = useState<GemmaAssignmentState | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const pending = saved?.status === 'awaiting-result' ? saved : null;
  const linked = saved && 'linkId' in saved ? saved : null;

  useEffect(() => {
    let current = true;
    void window.dosai.review.getGemmaAssignment().then((assignment) => {
      if (current) setSaved(assignment);
    }).catch(() => {
      if (current) setError('Could not read your saved Gemma assignment.');
    }).finally(() => {
      if (current) setBusy(false);
    });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (!linked || linked.status === 'm1-held' || busy) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const latest = await window.dosai.review.getGemmaAssignment();
        if (!current) return;
        setError('');
        setSaved(latest);
      } catch {
        if (!current) return;
        setError('Waiting to read the saved M1 status. Nothing will be resent.');
        timer = setTimeout(refresh, 1500);
      }
    };
    timer = setTimeout(refresh, 500);
    return () => { current = false; clearTimeout(timer); };
  }, [linked, busy]);

  async function run(operation: () => Promise<GemmaAssignmentState | null>) {
    setBusy(true);
    setError('');
    try {
      setSaved(await operation());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The Gemma assignment action failed.');
      const latest = await window.dosai.review.getGemmaAssignment().catch(() => undefined);
      if (latest !== undefined) setSaved(latest);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="receipt">
      <summary>Bounded Gemma assignment</summary>
      {(!saved || saved.status === 'stopped') && (
        <>
          <p>Gemma on M1 · Test coverage</p>
          <p className="hint">One synthetic review. Connect the one-use relay first. Approve the run separately on the M1.</p>
          <button type="button" disabled={busy} onClick={() => void run(() => window.dosai.review.sendGemmaAssignment())}>
            Send to M1
          </button>
          <button type="button" disabled={busy} onClick={() => void run(() => window.dosai.review.issueGemmaAssignment())}>
            Issue Gemma assignment
          </button>
        </>
      )}
      {linked && (
        <>
          <p role="status">{linked.status === 'm1-queued' ? 'Waiting for the M1 relay…' :
            linked.status === 'm1-waiting' ? 'Waiting for the M1 receipt. Check the local approval on the M1.' :
              'On hold. No matching receipt was saved. Nothing will be resent.'}</p>
          <p className="mono">SHA-256 {linked.assignment.assignmentSha256}</p>
          <button type="button" disabled={busy}
            onClick={() => void run(() => window.dosai.review.stopGemmaAssignment(linked.assignment.assignmentSha256))}>
            Stop Gemma assignment
          </button>
        </>
      )}
      {saved?.status === 'stopped' && <p>Intake stopped. Check the M1 for any work still running.</p>}
      {pending && (
        <>
          <label>
            Assignment JSON for the M1
            <textarea className="mono" rows={6} value={JSON.stringify(pending.assignment, null, 2)}
              readOnly spellCheck={false} onFocus={(event) => event.currentTarget.select()} />
          </label>
          <p className="hint">Save as assignment.json in the private M1 pilot folder. A separate M1 approval is required to run it.</p>
          <button type="button" disabled={busy}
            onClick={() => void run(() => window.dosai.review.importGemmaAssignment(pending.assignment.assignmentSha256))}>
            Import assigned Gemma receipt
          </button>
          <button type="button"
            onClick={() => void run(() => window.dosai.review.stopGemmaAssignment(pending.assignment.assignmentSha256))}>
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
