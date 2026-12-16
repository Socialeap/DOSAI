import { useEffect, useState } from 'react';
import type { HelloReviewView } from '../contracts/hello-review';

const stages = [
  ['Codex', 'Assign review', 'M5 12 12 5l7 7-7 7z'],
  ['Gemma', 'Check coverage', 'M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0'],
  ['Codex', 'Recommend tests', 'M4 6h16M4 12h10M4 18h6m4-1 2 2 5-6'],
] as const;

const labels = {
  idle: 'Ready to rehearse',
  approval: 'Waiting for lead approval',
  assigning: 'Assigning the review',
  assigned: 'Waiting for reviewer approval',
  reviewing: 'Checking sample labels',
  result: 'Reviewer report saved',
  synthesizing: 'Report saved · Preparing recommendation',
  complete: 'Recommendation saved',
  stopped: 'Stopped',
};

function status(view: HelloReviewView) {
  if (view.held) return view.reportStatus ? 'Report saved · Lead review on hold' : 'Review on hold · Stop before starting again';
  if (view.phase === 'stopped' && view.reportStatus) return 'Stopped · Report saved';
  if (view.needsFollowUp) return 'Follow-up needed';
  return labels[view.phase];
}

export function HelloReviewPanel() {
  const [view, setView] = useState<HelloReviewView>();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const saved = await window.dosai.helloReview.getSnapshot();
        if (!mounted) return;
        setView(saved);
        if (running || (saved.canStop && !saved.held)) timer = setTimeout(() => void read(), 200);
      } catch {
        if (mounted) setError('Could not read this review. Check its status before continuing.');
      }
    }
    void read();
    return () => { mounted = false; clearTimeout(timer); };
  }, [running, refresh]);

  async function act(start: boolean) {
    setError('');
    if (start) setRunning(true);
    try {
      const saved = start ? await window.dosai.helloReview.start() : await window.dosai.helloReview.stop();
      setView(saved);
    } catch {
      setError(start ? 'Could not start this review.' : 'Stop is unconfirmed. Check the saved status.');
    } finally {
      if (start) setRunning(false);
      setRefresh(value => value + 1);
    }
  }

  const phase = view?.phase ?? 'idle';
  const cursor = phase === 'complete' ? 3 : view?.reportStatus ? 2 :
    ['assigned', 'reviewing'].includes(phase) ? 1 : 0;
  const moving = view?.canStop && !view.held;
  return (
    <section className="hello-panel" aria-labelledby="hello-title">
      <header>
        <div>
          <p className="hello-kicker">Offline simulation · No model calls · $0</p>
          <h2 id="hello-title">Hello! · Button label review</h2>
        </div>
        <div className="actions">
          <button className="primary" disabled={!view?.canStart || running || !!error}
            onClick={() => void act(true)}>{view?.number ? 'New rehearsal' : 'Start rehearsal'}</button>
          <button disabled={!view?.canStop && !running} onClick={() => void act(false)}>Stop review</button>
        </div>
      </header>
      <ol className="hello-path" aria-label="Review progress">
        {stages.map(([name, job, path], index) => {
          const done = index < cursor;
          const active = index === cursor && moving;
          return (
            <li key={job} className={done ? 'done' : active ? 'current' : ''} aria-current={active ? 'step' : undefined}>
              <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">
                <path d={done ? 'm4 12 5 5 11-11' : path} />
              </svg>
              <div><strong>{name}</strong><span>{job}{done ? ' · Done' : ''}</span></div>
            </li>
          );
        })}
      </ol>
      <div role="status" className="hello-status">
        <strong>{view ? status(view) : 'Reading saved review'}</strong>
        {view?.reportStatus && <span>{view.findings} {view.findings === 1 ? 'finding' : 'findings'}
          {view.reportStatus === 'incomplete' ? ' · Incomplete' : ''}</span>}
      </div>
      {view?.summary && <p className="hello-summary">{view.summary}</p>}
      {error && <div role="alert" className="error">{error}{' '}
        <button onClick={() => { setError(''); setRefresh(value => value + 1); }}>Check status</button>
      </div>}
    </section>
  );
}
