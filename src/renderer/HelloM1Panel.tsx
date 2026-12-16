import { useEffect, useState } from 'react';
import type { M1HelloView } from '../contracts/hello-review';

const labels = {
  idle: 'Pair the M1 relay before sending.',
  queued: 'Waiting for the paired M1 to collect the assignment.',
  waiting: 'Sent · Waiting for local M1 approval or a report.',
  held: 'Connection interrupted · Stop intake and check the M1.',
  stopped: 'Intake stopped · Check the M1 for worker exit.',
  complete: 'M1 report saved',
};

export function HelloM1Panel() {
  const [view, setView] = useState<M1HelloView>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const next = await window.dosai.helloReview.getM1();
        if (!mounted) return;
        setView(next);
        if (next.status === 'queued' || next.status === 'waiting') timer = setTimeout(() => void read(), 350);
      } catch {
        if (mounted) setError('Could not read the saved M1 status.');
      }
    }
    void read();
    return () => { mounted = false; clearTimeout(timer); };
  }, [revision]);

  async function act(send: boolean) {
    setError('');
    if (send) setSending(true);
    try {
      setView(send ? await window.dosai.helloReview.sendM1() : await window.dosai.helloReview.stopM1());
    } catch {
      setError(send ? 'Send unavailable. Check the one-use Hello! relay and saved status.' :
        'Stop unconfirmed. Check both Macs.');
    } finally {
      if (send) setSending(false);
      refresh(n => n + 1);
    }
  }

  const active = view && ['queued', 'waiting', 'held'].includes(view.status);
  return (
    <section className="hello-panel hello-m1" aria-labelledby="m1-heading">
      <header>
        <div>
          <p className="hello-kicker">Hello! · Local reviewer · Separate M1 approval</p>
          <h2 id="m1-heading">Gemma 4 on M1</h2>
        </div>
        <div className="actions">
          {active || sending ?
            <button onClick={() => void act(false)}>Stop M1 review</button> :
            <button disabled={!view || !!error} onClick={() => void act(true)}>Send Hello! to M1</button>}
        </div>
      </header>
      <div className="hello-status" role="status">
        <strong>{view ? labels[view.status] : 'Checking local status'}</strong>
        {view?.reportStatus && <span>{view.reportStatus} · {view.findings} reported</span>}
      </div>
      {view?.recommendation && <p className="hello-summary">Local rule-based summary · {view.recommendation}</p>}
      {view?.digest && <details><summary>Approval fingerprint</summary><code>{view.digest}</code></details>}
      {error && <div role="alert" className="error">{error}{' '}
        <button onClick={() => { setError(''); refresh(n => n + 1); }}>Check status</button></div>}
    </section>
  );
}
