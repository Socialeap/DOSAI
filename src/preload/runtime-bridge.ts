import { ipcRenderer } from 'electron';

import {
  APPLICATION_IPC, HELLO_REVIEW_IPC, TAGGED_HANDOFF_IPC, TEAM_ROSTER_IPC, VISIT_PRACTICE_IPC, type DosaiBridge,
} from '../contracts/ipc';
import type { VisitFindingIds } from '../contracts/visit-practice';
import type { TeamRoleId } from '../contracts/team-roster';
import { createReviewBridge } from './review-bridge';

export function createRuntimeBridge(): DosaiBridge {
  return Object.freeze({
    review: createReviewBridge(),
    helloReview: Object.freeze({
      getSnapshot: noArgumentChannel(HELLO_REVIEW_IPC.getSnapshot),
      start: noArgumentChannel(HELLO_REVIEW_IPC.start),
      stop: noArgumentChannel(HELLO_REVIEW_IPC.stop),
      getM1: noArgumentChannel(HELLO_REVIEW_IPC.getM1),
      pairM1: noArgumentChannel(HELLO_REVIEW_IPC.pairM1),
      sendM1: noArgumentChannel(HELLO_REVIEW_IPC.sendM1),
      stopM1: noArgumentChannel(HELLO_REVIEW_IPC.stopM1),
    }),
    taggedHandoff: Object.freeze({
      getSnapshot: noArgumentChannel(TAGGED_HANDOFF_IPC.getSnapshot),
      start: noArgumentChannel(TAGGED_HANDOFF_IPC.start),
      resume: noArgumentChannel(TAGGED_HANDOFF_IPC.resume),
      stop: noArgumentChannel(TAGGED_HANDOFF_IPC.stop),
    }),
    visitPractice: Object.freeze({
      getSnapshot: noArgumentChannel(VISIT_PRACTICE_IPC.getSnapshot),
      start: noArgumentChannel(VISIT_PRACTICE_IPC.start),
      resume: noArgumentChannel(VISIT_PRACTICE_IPC.resume),
      stop: noArgumentChannel(VISIT_PRACTICE_IPC.stop),
      acknowledge: (findings: VisitFindingIds, ...extra: unknown[]) => {
        if (extra.length !== 0) return Promise.reject(new TypeError('Unexpected Visit preferences arguments'));
        return ipcRenderer.invoke(VISIT_PRACTICE_IPC.acknowledge, findings);
      },
    }),
    teamRoster: Object.freeze({
      getSnapshot: noArgumentChannel(TEAM_ROSTER_IPC.getSnapshot),
      requestJoin: (id: TeamRoleId, ...extra: unknown[]) => {
        if (extra.length !== 0) return Promise.reject(new TypeError('Unexpected Team join arguments'));
        return ipcRenderer.invoke(TEAM_ROSTER_IPC.requestJoin, id);
      },
    }),
    runtime: Object.freeze({
      getSnapshot: (...arguments_: unknown[]) => {
        if (arguments_.length !== 0) {
          return Promise.reject(new TypeError('runtime.getSnapshot accepts no arguments'));
        }

        return ipcRenderer.invoke(APPLICATION_IPC.getRuntimeSnapshot);
      },
    }),
  });
}

function noArgumentChannel(channel: (typeof TAGGED_HANDOFF_IPC)[keyof typeof TAGGED_HANDOFF_IPC] |
  (typeof HELLO_REVIEW_IPC)[keyof typeof HELLO_REVIEW_IPC] |
  (typeof TEAM_ROSTER_IPC)['getSnapshot'] |
  Exclude<(typeof VISIT_PRACTICE_IPC)[keyof typeof VISIT_PRACTICE_IPC], typeof VISIT_PRACTICE_IPC.acknowledge>) {
  return (...args: unknown[]) => {
    if (args.length !== 0) return Promise.reject(new TypeError('This operation accepts no arguments'));
    return ipcRenderer.invoke(channel);
  };
}
