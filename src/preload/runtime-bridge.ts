import { ipcRenderer } from 'electron';

import { APPLICATION_IPC, TAGGED_HANDOFF_IPC, type DosaiBridge } from '../contracts/ipc';
import { createReviewBridge } from './review-bridge';

export function createRuntimeBridge(): DosaiBridge {
  return Object.freeze({
    review: createReviewBridge(),
    taggedHandoff: Object.freeze({
      getSnapshot: noArgumentChannel(TAGGED_HANDOFF_IPC.getSnapshot),
      start: noArgumentChannel(TAGGED_HANDOFF_IPC.start),
      resume: noArgumentChannel(TAGGED_HANDOFF_IPC.resume),
      stop: noArgumentChannel(TAGGED_HANDOFF_IPC.stop),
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

function noArgumentChannel(channel: (typeof TAGGED_HANDOFF_IPC)[keyof typeof TAGGED_HANDOFF_IPC]) {
  return (...args: unknown[]) => {
    if (args.length !== 0) return Promise.reject(new TypeError('taggedHandoff accepts no arguments'));
    return ipcRenderer.invoke(channel);
  };
}
