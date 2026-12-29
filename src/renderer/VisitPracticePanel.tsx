import { useEffect, useRef, useState } from 'react';
import type { VisitPracticeView } from '../contracts/visit-practice';
import { PracticeScene } from './PracticeScene';
import './hello-practice.css';

const reviewerNames = { review: 'Baseline reviewer', test: 'Patch verifier' };
type Action = 'start' | 'resume' | 'stop' | 'acknowledge';

export function VisitPracticePanel() {
  const [view, setView] = useState<VisitPracticeView>();
  const [pending, setPending] = useState<Action>();
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const inFlight = useRef<Action | undefined>(undefined);

  useEffect(() => {
    const ticket = generation.current;
    let mounted = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      try {
        const saved = await window.dosai.visitPractice.getSnapshot();
        if (!mounted || generation.current !== ticket) return;
        setView(saved);
        if (pending || saved.active) timer = setTimeout(() => void read(), 150);
      } catch {
        if (mounted && generation.current === ticket) setError(true);
      }
    }
    void read();
    return () => { mounted = false; clearTimeout(timer); };
  }, [pending, refresh]);

  async function act(action: Action) {
    if (inFlight.current && (action !== 'stop' || inFlight.current === 'stop')) return;
    const unread = view?.findings.filter(item => !item.acknowledged) ?? [];
    const [first, second] = unread;
    if (action === 'acknowledge' && (!first || !second || unread.length !== 2)) return;
    const ticket = ++generation.current;
    inFlight.current = action;
    setPending(action);
    setError(false);
    try {
      let saved: VisitPracticeView;
      if (action === 'stop') saved = await window.dosai.visitPractice.stop();
      else if (action === 'resume') saved = await window.dosai.visitPractice.resume();
      else if (action === 'start') saved = await window.dosai.visitPractice.start();
      else {
        if (!first || !second) return;
        saved = await window.dosai.visitPractice.acknowledge([first.deliveryId, second.deliveryId]);
      }
      if (ticket === generation.current) setView(saved);
    } catch {
      if (ticket === generation.current) setError(true);
    } finally {
      if (ticket === generation.current) {
        generation.current++;
        inFlight.current = undefined;
        setPending(undefined);
        setRefresh(value => value + 1);
      }
    }
  }

  const reviewer = view?.tasks.test ?? 'Waiting';
  const baseline = view?.tasks.review ?? 'Waiting';
  const stage = reviewer === 'Waiting to resume' || baseline === 'Waiting to resume' ? 'held'
    : pending === 'stop' ? 'stopping' : view?.active ? 'reviewing' : view?.phase ?? 'loading';
  const caption = view?.phase === 'stopped' ? 'Closed' : view?.phase === 'complete' ? 'Findings' : 'Fixture';
  const lead = view?.pending ? `${view.pending} pending` : view?.phase === 'complete' ? 'Receipt saved' :
    view?.phase === 'stopped' ? 'Session closed' : 'Coordinating';

  return (
    <section className="hello-panel hello-practice" aria-labelledby="visit-title" data-phase={stage}>
      <header>
        <div>
          <p className="hello-kicker">Offline practice</p>
          <h2 id="visit-title">Visit preferences</h2>
        </div>
        <div className="practice-scope">Scripted on this Mac · No model calls · $0</div>
      </header>
      <PracticeScene stage={stage} caption={caption} leadName="Offline lead" lead={lead}
        reviewerName={reviewerNames.test} reviewer={reviewer} />
      <div className="practice-card">
        <div role="status" aria-atomic="true">
          <strong>{error ? 'Practice status unconfirmed' : view?.status ?? 'Reading the saved practice'}</strong>
          <p>{reviewerNames.review} · {baseline}. {reviewerNames.test} · {reviewer}.</p>
        </div>
        <div className="actions">
          {view?.canStart && <button className="primary" type="button" disabled={!!pending || error}
            onClick={() => void act('start')}>{view.phase === 'idle' ? 'Run review' : 'New rehearsal'}</button>}
          {(view?.canResume || pending === 'resume') && <button className="primary" type="button"
            disabled={!!pending || error} onClick={() => void act('resume')}>Resume review</button>}
          {view?.canStop && <button className="practice-stop" type="button" disabled={pending === 'stop'}
            onClick={() => void act('stop')}>Stop session</button>}
          {view?.pending === 2 && view.phase === 'complete' && <button className="primary" type="button"
            disabled={!!pending || error || !view.canAcknowledge}
            onClick={() => void act('acknowledge')}>Confirm receipt of 2 findings</button>}
          {error && <button type="button" onClick={() => { setError(false); setRefresh(value => value + 1); }}>Check status</button>}
        </div>
      </div>
      {!!view?.findings.length && <div className="practice-results">
        <ul aria-label="Visit preferences lead inbox">
          {view.findings.map(item => <li key={item.deliveryId}>
            <div><b>{reviewerNames[item.task]} · {item.acknowledged ? 'Acknowledged' : 'Pending'}</b><p>{item.note}</p></div>
          </li>)}
        </ul>
      </div>}
    </section>
  );
}
