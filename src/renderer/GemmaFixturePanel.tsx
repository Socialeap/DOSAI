import { useEffect, useState } from 'react';
import type { SavedGemmaFixture } from '../contracts/review-session';
import { GemmaAssignmentPanel } from './GemmaAssignmentPanel';

export function GemmaFixturePanel() {
  const [receipt, setReceipt] = useState<SavedGemmaFixture | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    void window.dosai.review.getGemmaFixture().then((saved) => {
      if (current) setReceipt(saved);
    }).catch(() => {
      if (current) setError('Could not read the local Gemma receipt.');
    }).finally(() => {
      if (current) setBusy(false);
    });
    return () => { current = false; };
  }, []);

  async function importReceipt() {
    setBusy(true);
    setError('');
    try {
      setReceipt(await window.dosai.review.importGemmaFixture());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not import the local Gemma receipt.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="gemma-fixture-heading">
      <h3 id="gemma-fixture-heading">Gemma synthetic review</h3>
      {receipt ? (
        <>
          <p><strong>1 coverage finding</strong> · Missing empty-input test.</p>
          <p className="hint">Unsigned local receipt · Synthetic sample</p>
        </>
      ) : (
        <button type="button" disabled={busy} onClick={() => void importReceipt()}>Import Gemma receipt</button>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <GemmaAssignmentPanel />
    </section>
  );
}
