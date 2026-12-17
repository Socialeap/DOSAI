import { useEffect, useRef, useState } from 'react';
import type { HelloReviewView } from '../contracts/hello-review';
import { HelloScene } from './HelloScene';
import './hello-practice.css';

const cards = {
  idle: ['Ready to rehearse', 'Start to see how the team checks two sample labels. You’ll get two approval prompts.', 'Assigns the test', 'Checks the labels', 'Sample'],
  approval: ['Waiting for lead approval', 'Check the first request in the Mac dialog.', 'Needs permission', 'Waiting', 'Permission'],
  assigning: ['Assigning the review', 'The lead is passing the sample labels to the reviewer.', 'Assigning', 'Waiting', 'To reviewer'],
  assigned: ['Waiting for reviewer approval', 'The reviewer needs your permission to check the sample.', 'Assigned', 'Needs permission', 'Permission'],
  reviewing: ['Checking sample labels', 'The reviewer is looking for text that overflows or breaks an emoji.', 'Waiting for report', 'Checking labels', 'Checking'],
  result: ['Reviewer report saved', 'The report is ready for the lead.', 'Waiting for report', 'Report saved', 'To lead'],
  synthesizing: ['Preparing recommendation', 'The lead is turning the saved report into suggested tests.', 'Reading report', 'Report saved', 'To lead'],
  complete: ['Recommendation saved', 'Read the findings and open the lead’s test notes below. No code was changed.', 'Advice ready', 'Report saved', 'Delivered'],
  stopped: ['Stopped', 'This rehearsal ended before a report was saved. A new rehearsal needs fresh approvals.', 'Stopped', 'Stopped', 'Closed'],
} as const;

type Card = readonly [string, string, string, string, string];

function describe(view: HelloReviewView | undefined, pending: 'start' | 'stop' | null, error: string): Card {
  if (error) return ['Status unconfirmed', error, 'Unconfirmed', 'Unconfirmed', 'Check status'];
  if (pending === 'stop') return ['Stopping rehearsal', 'Waiting for the saved status.', 'Stopping', 'Stopping', 'Closing'];
  if (!view || (pending === 'start' && view.canStart)) {
    return ['Reading review', 'Checking saved progress on this Mac.', 'Waiting', 'Waiting', 'Checking'];
  }
  if (view.held) return [
    view.reportStatus ? 'Report saved · Lead review on hold' : 'Review on hold',
    view.phase === 'approval' || view.phase === 'assigned'
      ? 'No approval was recorded for this step. Stop this rehearsal before trying again.'
      : 'No work will restart automatically. Stop this rehearsal before trying again.',
    'On hold', view.reportStatus ? 'Report saved' : 'On hold', 'On hold',
  ];
  if (view.phase === 'stopped' && view.reportStatus) return [
    'Stopped · Report saved', 'The findings are still here. The lead did not finish a recommendation.',
    'Stopped', 'Report saved', 'Closed',
  ];
  if (view.needsFollowUp) return ['Follow-up needed', 'Check the saved report before continuing.', 'Needs review', 'Report saved', 'Follow-up'];
  return cards[view.phase];
}

function Findings({ view }: { view: HelloReviewView }) {
  return (
    <div className="practice-results">
      {view.issues.length > 0 && <ul aria-label="Saved findings">
        {view.issues.map(issue => {
          const overflow = issue.kind === 'respect-limit';
          return (
            <li key={issue.kind}>
              <div className="practice-example" aria-hidden="true">
                <span>{issue.sample}</span><span>→</span>
                {overflow ? <strong>{'.'.repeat(issue.limit)}<em>{'.'.repeat(3 - issue.limit)}</em></strong> :
                  <strong><em className="practice-cut">😀</em>...</strong>}
              </div>
              <div>
                <b>{overflow ? 'The dots don’t fit' : 'An emoji breaks apart'}</b>
                <p>{overflow ? 'Three dots exceed the limit of ' + issue.limit + '.' :
                  'Shortening the text cuts an emoji in half.'}</p>
              </div>
            </li>
          );
        })}
      </ul>}
      {view.summary && <details className="practice-advice">
        <summary>Lead’s test notes
          {view.reportStatus === 'findings' && !view.needsFollowUp &&
            <span>Test each problem above, plus a label that fits exactly.</span>}
        </summary>
        <p>{view.summary}</p>
      </details>}
    </div>
  );
}

export function HelloReviewPanel() {
  const [view, setView] = useState<HelloReviewView>();
  const [pending, setPending] = useState<'start' | 'stop' | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const inFlight = useRef<'start' | 'stop' | null>(null);

  // The engine owns progress. A poll never advances a step. Fence older
  // responses synchronously, including a Start that settles after Stop.
  useEffect(() => {
    let mounted = true;
    const ticket = generation.current;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const saved = await window.dosai.helloReview.getSnapshot();
        if (!mounted || ticket !== generation.current) return;
        setView(saved);
        if (pending === 'start' || (saved.canStop && !saved.held) ||
          (saved.phase === 'stopped' && !saved.canStart)) {
          timer = setTimeout(() => void read(), 150);
        }
      } catch {
        if (mounted && ticket === generation.current) setError('Could not read the saved review. Check its status before continuing.');
      }
    }
    if (pending !== 'stop') void read();
    return () => { mounted = false; clearTimeout(timer); };
  }, [pending, refresh]);

  async function act(start: boolean) {
    if (inFlight.current === 'stop' || (start && inFlight.current)) return;
    const ticket = ++generation.current;
    inFlight.current = start ? 'start' : 'stop';
    setPending(inFlight.current);
    setError('');
    try {
      const saved = start ? await window.dosai.helloReview.start() : await window.dosai.helloReview.stop();
      if (ticket === generation.current) setView(saved);
    } catch {
      if (ticket === generation.current) setError(start ? 'Could not start this review.' : 'Stop is unconfirmed. Check the saved status.');
    } finally {
      if (ticket === generation.current) {
        generation.current++;
        inFlight.current = null;
        setPending(null);
        setRefresh(value => value + 1);
      }
    }
  }

  const [title, hint, lead, reviewer, caption] = describe(view, pending, error);
  const current = error || (pending === 'start' && view?.canStart) ? undefined : view;
  const stage = error ? 'error' : pending === 'stop' ? 'stopping' : current?.held ? 'held' :
    current?.needsFollowUp ? 'follow-up' : current?.phase ?? 'loading';
  const canStop = pending !== 'stop' && (view?.canStop || pending === 'start');
  const steps = [
    ['Lead approval', current?.leadApproved],
    ['Reviewer approval', current?.reviewerApproved],
    ['Report saved', !!current?.reportStatus],
    ['Advice saved', !!current?.summary],
  ] as const;
  const next = steps.findIndex(([, done]) => !done);

  return (
    <section className="hello-panel hello-practice" aria-labelledby="hello-title" data-phase={stage}>
      <header>
        <div>
          <p className="hello-kicker">Hello! · Offline practice</p>
          <h2 id="hello-title">Do the button labels fit?</h2>
        </div>
        <div className="practice-scope">Scripted on this Mac · No model calls · $0</div>
      </header>
      <div className="practice-field">
        <svg className="practice-waves" viewBox="0 0 1200 250" preserveAspectRatio="none" aria-hidden="true">
          {Array.from({length: 24}, (_, i) => <path key={i}
            d={`M0 ${55 + i*6} C190 ${-35+i*9} 250 ${280-i*7} 600 150 S1000 ${48+i*9} 1200 ${120-i*4}`} />)}
        </svg>
        <div className="practice-team">
          <HelloScene />
          <div className="practice-lane" aria-hidden="true"><i /></div>
          <div className="practice-node">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={
                stage === 'complete' ? 'm4 12 5 5L20 6' :
                stage === 'stopped' || stage === 'stopping' ? 'M6 6h12v12H6z' :
                stage === 'error' || stage === 'held' || stage === 'follow-up' ? 'M12 5v9m0 4v1' :
                stage === 'approval' || stage === 'assigned' ? 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM9 11l2 2 4-4' :
                stage === 'reviewing' ? 'M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0' :
                'M6 3h8l4 4v14H6zM9 11h6m-6 4h5'
              } />
            </svg>
            <span>{caption}</span>
          </div>
          <div className="practice-person"><b>Codex · Lead</b><span>{lead}</span></div>
          <div className="practice-person practice-peer"><b>Gemma · Reviewer</b><span>{reviewer}</span></div>
        </div>
      </div>
      <div className="practice-card">
        <div role="status" aria-atomic="true">
          <strong>{title}</strong>
          {current?.reportStatus && <span className="practice-count">{current.findings} {current.findings === 1 ? 'finding' : 'findings'}
            {current.reportStatus === 'incomplete' ? ' · Incomplete' : ''}</span>}
          <p>{hint}</p>
        </div>
        <div className="actions">
          <button className="primary" disabled={!view?.canStart || !!pending || !!error}
            hidden={!!canStop || pending === 'stop'} onClick={() => void act(true)}>
            {view?.number ? 'New rehearsal' : 'Start rehearsal'}
          </button>
          <button className="practice-stop" hidden={!canStop && pending !== 'stop'}
            disabled={!canStop} onClick={() => void act(false)}>Stop review</button>
          {error && <button onClick={() => { setError(''); setRefresh(value => value + 1); }}>Check status</button>}
        </div>
      </div>
      <ol className="practice-steps" aria-label="Review progress">
        {steps.map(([label, done], i) => {
          const active = i === next && current?.canStop && !current.held && pending !== 'stop';
          return <li key={label} className={done ? 'done' : ''} aria-current={active ? 'step' : undefined}>
            <span aria-hidden="true">{done ? '✓' : i+1}</span>
            <span className="practice-sr">{done ? 'Confirmed · ' : 'Pending · '}</span>{label}
          </li>;
        })}
      </ol>
      {current?.reportStatus && <Findings view={current} />}
    </section>
  );
}
