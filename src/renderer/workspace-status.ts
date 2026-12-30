import type { M1HelloView } from '../contracts/hello-review';
import type { VisitPracticeView } from '../contracts/visit-practice';
import type { VisitPracticeAction } from './VisitPracticePanel';

export const workspaceStations = {
  lead: { id: 'local-lead', machine: 'M4', role: 'Local lead', place: 'Lead desk', heading: 'visit-title' },
  reviewer: { id: 'gemma-reviewer', machine: 'M1', role: 'Gemma 4 reviewer', place: 'Review booth', heading: 'm1-heading' },
} as const;

type Station = (typeof workspaceStations)[keyof typeof workspaceStations];
type Readiness = Readonly<{
  tone: 'ready' | 'attention' | 'working' | 'neutral';
  title: string;
  detail: string;
}>;

type InboxItem = Readonly<{
  id: string;
  station: Station;
  title: string;
  detail: string;
  action: 'resume' | 'acknowledge' | 'check-practice' | 'view-visit' | 'view-handoff' | 'waiting';
}>;

export function workspaceInboxTarget(item: InboxItem, part: 'title' | 'action') {
  return `workspace-inbox-${item.id}-${part}`;
}

function savedFindings(count: number | undefined) {
  return count ? `${count} saved finding${count === 1 ? '' : 's'}` : undefined;
}

function visitAttention(view: VisitPracticeView | undefined, pending: VisitPracticeAction | undefined, error: boolean) {
  if (error) return {
    id: 'visit-unconfirmed', station: workspaceStations.lead, action: 'check-practice',
    title: 'Check practice status', detail: 'DOSAI could not confirm the saved review.',
  } satisfies InboxItem;
  if (view?.canResume || pending === 'resume') return {
    id: 'visit-resume', station: workspaceStations.lead, action: 'resume',
    title: 'Pick up where you left off', detail: 'Resume Visit preferences at the saved checkpoint.',
  } satisfies InboxItem;
  if ((view?.phase === 'complete' && view.pending === 2 && view.canAcknowledge) || pending === 'acknowledge') return {
    id: 'visit-receipt', station: workspaceStations.lead, action: 'acknowledge',
    title: '2 findings are ready', detail: 'Acknowledge both findings in one Mac confirmation.',
  } satisfies InboxItem;
  if (view?.phase === 'complete' && view.pending > 0) return {
    id: 'visit-findings', station: workspaceStations.lead, action: 'view-visit',
    title: 'Check the saved findings', detail: view.status,
  } satisfies InboxItem;
  if (pending === 'start' && !view?.active) return {
    id: 'visit-start', station: workspaceStations.lead, action: 'waiting',
    title: 'Review the request on this Mac', detail: 'Visit preferences starts after the native approval.',
  } satisfies InboxItem;
}

type ReviewerStatus = Readiness & {
  attention?: Readonly<{ title: string; detail: string; target?: string }>;
};

const linkStatuses = {
  standby: { tone: 'neutral', title: 'Awaiting pairing', detail: 'DOSAI-Link is open on the M4. Connect to check the M1.' },
  armed: { tone: 'neutral', title: 'Awaiting pairing', detail: 'The one-use link is open. Connect to check the M1.' },
  connecting: { tone: 'working', title: 'Checking M1', detail: 'Checking the machine, available memory and reviewer files.' },
  paired: { tone: 'ready', title: 'Ready for transfer review', detail: 'The M1 passed the checks for this Hello! handoff.',
    attention: { title: 'Review the Hello! transfer', detail: 'Sending the assignment requires approval on the M4.',
      target: 'hello-m1-send' } },
  memory: { tone: 'attention', title: 'Memory hold', detail: 'The M1 must have at least 70% free memory and normal pressure.',
    attention: { title: 'M1 needs more memory', detail: 'The memory gate held the connection before transfer.' } },
  unavailable: { tone: 'attention', title: 'Setup check failed', detail: 'Check the M1 desktop login, reviewer files and workload gate.',
    attention: { title: 'Check M1 setup', detail: 'DOSAI could not finish checking the M1.' } },
  unreachable: { tone: 'attention', title: 'Connection lost', detail: 'Check the M1 and the one-use link.',
    attention: { title: 'Check the M1 connection', detail: 'The link lost contact with the M1.' } },
  expired: { tone: 'attention', title: 'Pairing expired', detail: 'A fresh connection check is required for another transfer.' },
  stopped: { tone: 'neutral', title: 'Pairing closed', detail: 'DOSAI-Link will need a fresh connection before another handoff.' },
} satisfies Record<NonNullable<M1HelloView['pairing']>, ReviewerStatus>;

function reviewerStatus(view: M1HelloView | undefined, busy: boolean, error: boolean, now: number): ReviewerStatus {
  if (error) return {
    tone: 'attention', title: 'Status unconfirmed', detail: 'DOSAI could not read the local handoff journal.',
    attention: { title: 'Check the Hello! handoff', detail: 'Refresh the saved status before continuing.',
      target: 'hello-m1-check-status' },
  };
  if (!view || busy) return { tone: 'neutral', title: 'Checking status', detail: 'Reading the latest Hello! status.' };
  if (view.status === 'held' || view.status === 'waiting' || view.status === 'queued') {
    if (view.progress === 'denied' || view.outcome === 'denied') return {
      tone: 'neutral', title: 'Approval declined', detail: 'The M1 declined the Hello! request.',
    };
    if (view.status === 'held' || view.progress === 'failed' || view.progress === 'approved-held') return {
      tone: 'attention', title: 'Review on hold', detail: 'DOSAI has no confirmed result for this handoff.',
      attention: { title: 'Check the M1 reviewer', detail: 'Verify what happened on the M1 before sending another assignment.' },
    };
    if (view.status === 'queued' || view.progress === 'transferring') return {
      tone: 'working', title: 'Transfer pending', detail: 'Waiting for the M1 to confirm delivery.',
    };
    if (view.progress === 'delivered') return {
      tone: 'attention', title: 'Assignment delivered', detail: 'The M1 has received the assignment and is waiting for local review.',
      attention: { title: 'Open DOSAI-Reviewer on the M1', detail: 'Start the local review when you’re ready.' },
    };
    if (view.progress === 'requested') return {
      tone: 'attention', title: 'M1 approval requested', detail: 'The native review is awaiting your decision on the M1.',
      attention: { title: 'Review Hello! on the M1', detail: 'Compare the fingerprint on the M1 before approving.' },
    };
    if (view.progress === 'approved') return {
      tone: 'working', title: 'Waiting for a report', detail: 'The M1 approved Hello!. DOSAI is waiting for a validated result.',
    };
    return { tone: 'neutral', title: 'Approval unconfirmed', detail: 'The assignment was sent. Check the Hello! handoff for updates.' };
  }
  if (view.pairing && view.pairing !== 'stopped') {
    const timed = view.pairing === 'armed' || view.pairing === 'connecting' || view.pairing === 'paired';
    return timed && !(Number.isFinite(view.pairExpires) && (view.pairExpires ?? 0) > now)
      ? linkStatuses.expired : linkStatuses[view.pairing];
  }
  if (view.status === 'stopped' || view.outcome === 'stopped') return {
    tone: 'neutral', title: 'Intake stopped', detail: 'Check the M1 directly to confirm the reviewer exited.',
  };
  if (view.status === 'complete') return view.leadDeliveryId
    ? { tone: 'neutral', title: 'Report received', detail: 'The local lead has the saved Hello! report.' }
    : { tone: 'neutral', title: 'Report saved', detail: 'The Hello! report is saved in the handoff journal.' };
  if (view.pairing === 'stopped') return linkStatuses.stopped;
  return { tone: 'neutral', title: 'M1 unchecked', detail: 'Open DOSAI-Link on the M4 to prepare a connection check.' };
}

export function getWorkspaceStatus({
  visit, visitPending, visitError, m1, m1Busy, m1Error, now,
}: {
  readonly visit: VisitPracticeView | undefined;
  readonly visitPending: VisitPracticeAction | undefined;
  readonly visitError: boolean;
  readonly m1: M1HelloView | undefined;
  readonly m1Busy: boolean;
  readonly m1Error: boolean;
  readonly now: number;
}) {
  const lead: Readiness = visitError
    ? { tone: 'attention', title: 'Status unconfirmed', detail: 'DOSAI could not read the local practice journal.' }
    : visit
      ? { tone: 'ready', title: 'Local journal available', detail: 'Visit preferences runs on this Mac.' }
      : { tone: 'neutral', title: 'Checking status', detail: 'Reading the local practice journal.' };
  const { attention, ...reviewer } = reviewerStatus(m1, m1Busy, m1Error, now);
  const inbox: InboxItem[] = [];
  const visitItem = visitAttention(visit, visitPending, visitError);
  if (visitItem) inbox.push(visitItem);
  if (attention) inbox.push({
    id: 'hello-m1', station: workspaceStations.reviewer, action: 'view-handoff',
    title: attention.title, detail: attention.detail,
  });
  return {
    inbox,
    readiness: [
      { station: workspaceStations.lead, ...lead },
      { station: workspaceStations.reviewer, ...reviewer },
    ],
    tasks: {
      [workspaceStations.lead.id]: {
        name: 'Visit preferences',
        status: (visitError ? undefined : visit?.status) ?? lead.title,
        result: visitError ? undefined : savedFindings(visit?.findings.length),
        attention: visitItem?.title,
        target: visitItem ? workspaceInboxTarget(visitItem,
          visitItem.action === 'waiting' || visitPending ? 'title' : 'action') : workspaceStations.lead.heading,
      },
      [workspaceStations.reviewer.id]: {
        name: 'Hello! handoff',
        status: reviewer.title,
        result: m1Error || m1Busy ? undefined : savedFindings(m1?.findings),
        attention: attention?.title,
        target: attention?.target ?? workspaceStations.reviewer.heading,
      },
    },
  };
}
