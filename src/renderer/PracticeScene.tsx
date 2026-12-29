import { HelloScene } from './HelloScene';

export function PracticeScene({ stage, caption, leadName, lead, reviewerName, reviewer }: {
  stage: string;
  caption: string;
  leadName: string;
  lead: string;
  reviewerName: string;
  reviewer: string;
}) {
  return (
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
        <div className="practice-person"><b>{leadName}</b><span>{lead}</span></div>
        <div className="practice-person practice-peer"><b>{reviewerName}</b><span>{reviewer}</span></div>
      </div>
    </div>
  );
}
