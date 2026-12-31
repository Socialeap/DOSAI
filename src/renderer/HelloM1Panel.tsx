import { useEffect, useRef, useState } from 'react';
import type { M1HelloView } from '../contracts/hello-review';

const pairing = {
  standby: 'M4 ready · Connect when you’re ready.',
  armed: 'M4 ready · Connect before this link expires.',
  connecting: 'Checking M1 identity, available memory and reviewer files…',
  paired: 'M1 connected · Ready for transfer approval.',
  memory: 'M1 memory hold · Requires 70% free and normal pressure. Nothing sent.',
  unavailable: 'M1 setup check failed · Check the desktop login, files and workload gate.',
  unreachable: 'Connection lost · Verify the M1 and the one-use link.',
  expired: 'Pairing expired · Check both Macs before preparing a new link.',
  stopped: 'Pairing stopped · No automatic retry.',
};
const progress = {
  transferring: 'Transfer approved · Waiting for M1 delivery confirmation.',
  delivered: 'Delivered · Double-click DOSAI-Reviewer on the M1.',
  requested: 'Approval requested · Compare the fingerprint on the M1 before approving.',
  approved: 'M1 approved · Waiting for a validated report.',
  denied: 'M1 approval denied · No automatic retry.',
  'approved-held': 'M1 approved · Reviewer held before a valid report. Check the M1.',
  failed: 'M1 reviewer held · Check the local reviewer before continuing.',
};
function describe(v: M1HelloView) {
  if (v.outcome === 'stopped' && (!v.pairing || v.pairing === 'stopped')) {
    return 'Intake stopped · Verify worker exit on the M1.';
  }
  if (v.status === 'queued') return 'Transfer approved · Waiting for the relay.';
  if (v.status === 'held') {
    if (v.outcome === 'denied') return progress.denied;
    if (v.progress === 'failed' || v.progress === 'approved-held') {
      return 'Outcome unknown · ' + progress[v.progress];
    }
    return 'Outcome unknown · Check the M1 before any new assignment.';
  }
  if (v.status === 'waiting') return v.progress ? progress[v.progress] : 'Sent · M1 approval unconfirmed.';
  if (v.pairing) return pairing[v.pairing];
  return v.status === 'complete' ? 'M1 report saved' : 'Double-click DOSAI-Link on this Mac to enable pairing.';
}

export function useHelloM1() {
  const [view, setView] = useState<M1HelloView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let mounted = true;
    async function read() {
      const ticket = revision.current;
      try {
        const next = await window.dosai.helloReview.getM1();
        if (mounted && ticket === revision.current) setView(next);
      } catch {
        if (mounted && ticket === revision.current) setError('Status unavailable. Check the local journal.');
      }
      if (mounted) timer = setTimeout(read, view?.pairExpires || view?.status === 'waiting' ||
        view?.status === 'queued' ? 400 : 1500);
    }
    if (!busy && !error) void read();
    return () => { mounted = false; clearTimeout(timer); };
  }, [busy, error, view?.pairExpires, view?.status]);

  async function act(action: 'pair' | 'send' | 'stop') {
    const ticket = ++revision.current;
    setBusy(true);
    setError('');
    try {
      const next = action === 'pair' ? await window.dosai.helloReview.pairM1() :
        action === 'send' ? await window.dosai.helloReview.sendM1() : await window.dosai.helloReview.stopM1();
      if (ticket === revision.current) setView(next);
    } catch {
      if (ticket === revision.current) setError(action === 'stop' ? 'Stop unconfirmed. Check both Macs.' :
        'Request unconfirmed. Check status before continuing.');
    } finally { if (ticket === revision.current) setBusy(false); }
  }
  function checkStatus() {
    setView(undefined);
    setError('');
  }

  return { view, busy, error, act, checkStatus };
}

export function HelloM1Panel({ hello }: { readonly hello: ReturnType<typeof useHelloM1> }) {
  const { view, busy, error, act, checkStatus } = hello;
  const active = view && ['queued', 'waiting', 'held'].includes(view.status);
  const standby = view?.pairing === 'standby';
  const pending = !!view?.pairExpires;
  const ready = view?.pairing === 'paired';
  const seconds = Math.max(0, Math.ceil(((view?.pairExpires ?? 0) - Date.now()) / 1000));
  const prior = !!view?.pairing && !!view.digest && !active;
  const denied = !prior && view?.progress === 'denied';
  const legacy = view?.status === 'complete' && !view.progress && !prior;
  const previousReport = !busy && !error ? view?.previousLeadReport : undefined;
  const examples = !busy && !error ? view?.leadReportExamples ?? previousReport?.examples : undefined;
  const recommendation = previousReport?.recommendation ?? view?.recommendation;
  const step = !view || error ? 0 : prior ? (ready ? 1 : 0) : view.status === 'complete' ? 4 :
    view.progress === 'approved' || view.progress === 'approved-held' ? 3 : view.progress && view.progress !== 'transferring' ? 2 :
    ready || view.digest ? 1 : 0;
  return (
    <section className="hello-panel hello-m1" aria-labelledby="m1-heading">
      <header>
        <div>
          <p className="hello-kicker">Hello! · Local reviewer · Separate M1 approval</p>
          <h2 id="m1-heading" tabIndex={-1}>Gemma 4 on M1</h2>
        </div>
        <div className="actions">
          {!active && !busy && !ready && <button disabled={(!standby && view?.pairing !== 'armed') || !!error}
            onClick={() => void act('pair')}>Connect M1</button>}
          {!active && !busy && <button id="hello-m1-send" disabled={!ready || !!error}
            onClick={() => void act('send')}>Send Hello! to M1</button>}
          {(active || standby || pending || busy || error) && <button onClick={() => void act('stop')}>Stop M1 review</button>}
        </div>
      </header>
      <ol className="m1-steps" aria-label="Confirmed milestones">
        {['Paired', 'Delivered', 'M1 approved', 'Report saved'].map((label, i) =>
          <li key={label} className={step > i && !(legacy && i === 2) ? 'confirmed' : ''}>
            {denied && i === 2 ? 'Approval denied' : legacy && i === 2 ? 'Approval untracked' : (step > i ? '✓ ' : (i + 1) + ' ') + label}</li>)}
      </ol>
      <div className="hello-status">
        <strong role="status">{error ? 'Connection status unknown' : busy ? 'Waiting for confirmation…' :
          view ? describe(view) : 'Checking local status…'}</strong>
        {pending && !active && !error && <span>{seconds}s remaining</span>}
      </div>
      {examples && <h3 id={previousReport ? 'hello-previous-report' : 'hello-lead-report'} tabIndex={-1}>
        {previousReport ? 'Previous Hello! report' : 'Saved Hello! report'}
      </h3>}
      {recommendation && <p className="hello-summary" data-lead-delivery={view?.leadDeliveryId}
        data-previous-lead-delivery={previousReport?.deliveryId}>
        {(prior || previousReport) && 'Previous report · '}{view?.leadDeliveryId && 'Local lead received report · '}
        {previousReport?.reportStatus ?? view?.reportStatus} · {previousReport?.examples.length ?? view?.findings} reported · {recommendation}
      </p>}
      {examples && (examples.length > 0 ? <div className="practice-results">
        <ul aria-label="Hello! report examples">
          {examples.map(({ kind, sample, limit }) => <li key={kind}>
            <div>
              <b>{kind === 'respect-limit' ? 'Label exceeds the limit' : 'An emoji is split'}</b>
              <p>Sample label “{sample}” · Limit {limit}</p>
            </div>
          </li>)}
        </ul>
      </div> : <p>No examples reported.</p>)}
      {view?.digest && <details key={view.digest} open={view.status === 'waiting'}>
        <summary>{prior ? 'Previous approval fingerprint' : 'Approval fingerprint'}</summary><code>{view.digest}</code>
      </details>}
      {error && <div role="alert" className="error">{error}{' '}
        <button id="hello-m1-check-status" onClick={checkStatus}>Check status</button></div>}
    </section>
  );
}
