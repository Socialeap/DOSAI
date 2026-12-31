import { useEffect, useRef, useState } from 'react';
import type { VisitPracticeView } from '../contracts/visit-practice';
import { PracticeScene } from './PracticeScene';
import { WorkspaceJump } from './WorkspaceJump';
import './hello-practice.css';

export const reviewerNames = { review: 'Baseline reviewer', test: 'Patch verifier' };
export type VisitPracticeAction = 'start' | 'resume' | 'stop' | 'acknowledge';

export function useVisitPractice() {
  const [view, setView] = useState<VisitPracticeView>();
  const [pending, setPending] = useState<VisitPracticeAction>();
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const inFlight = useRef<VisitPracticeAction | undefined>(undefined);
  const pendingFindings = view?.findings.filter(item => !item.acknowledged) ?? [];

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

  async function act(action: VisitPracticeAction) {
    if (inFlight.current && (action !== 'stop' || inFlight.current === 'stop')) return;
    const [first, second] = pendingFindings;
    if (action === 'acknowledge' && (!first || !second || pendingFindings.length !== 2)) return;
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

  function checkStatus() {
    setView(undefined);
    setError(false);
    setRefresh(value => value + 1);
  }

  return { view, pendingFindings, pending, error, act, checkStatus };
}

export function VisitPracticePanel({ practice }: { readonly practice: ReturnType<typeof useVisitPractice> }) {
  const { view, pending, error } = practice;
  const reviewer = view?.tasks.test ?? 'Waiting';
  const baseline = view?.tasks.review ?? 'Waiting';
  const stage = reviewer === 'Waiting to resume' || baseline === 'Waiting to resume' ? 'held'
    : pending === 'stop' ? 'stopping' : view?.active ? 'reviewing' : view?.phase ?? 'loading';
  const caption = view?.phase === 'stopped' ? 'Closed' : view?.phase === 'complete' ? 'Findings' : 'Fixture';
  const lead = view?.pending ? `${view.pending} pending` : view?.phase === 'complete' ? 'Receipt saved' :
    view?.phase === 'stopped' ? 'Session closed' : 'Coordinating';
  const currentReceipt = view?.activity.some(item => item.kind === 'receipt');
  const priorReceipt = !error && !currentReceipt ? view?.lastSavedReceipt : undefined;

  return (
    <section className="hello-panel hello-practice" aria-labelledby="visit-title" data-phase={stage}>
      <header>
        <div>
          <p className="hello-kicker">Offline practice</p>
          <h2 id="visit-title" tabIndex={-1}>Visit preferences</h2>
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
        {(error || view?.canStart || view?.canStop || view?.canResume || view?.canAcknowledge) &&
          <WorkspaceJump target="workspace-inbox-title">Go to practice controls <span aria-hidden="true">↑</span></WorkspaceJump>}
      </div>
      {!!view?.findings.length && <div className="practice-results">
        {currentReceipt &&
          <h3 id="visit-receipt" tabIndex={-1}>Saved receipt</h3>}
        <ul aria-label="Visit preferences lead inbox">
          {view.findings.map(item => <li key={item.deliveryId}>
            <div><b>{reviewerNames[item.task]} · {item.acknowledged ? 'Acknowledged' : 'Pending'}</b><p>{item.note}</p></div>
          </li>)}
        </ul>
      </div>}
      {priorReceipt && <section className="practice-results" aria-labelledby="visit-receipt">
        <h3 id="visit-receipt" tabIndex={-1}>Last saved receipt</h3>
        <p>Rehearsal {priorReceipt.rehearsal} · Both findings acknowledged</p>
        <ul aria-label="Findings in the last saved receipt">
          {priorReceipt.findings.map(item => <li key={item.task}>
            <div><b>{reviewerNames[item.task]} · Acknowledged</b><p>{item.note}</p></div>
          </li>)}
        </ul>
      </section>}
    </section>
  );
}
