import type { TaggedHandoffView } from '../../contracts/tagged-handoff';

export const handoffId: string;

export function openTaggedHandoff(root: string, options: {
  approve(request: { resume: boolean; signal: AbortSignal }): Promise<boolean>;
  publish?(view: TaggedHandoffView): void;
  emptyDeclineObserved?(): void;
  lateReadbackObserved?(): void;
}): {
  getSnapshot(): TaggedHandoffView;
  start(): Promise<void>;
  resume(): Promise<void>;
  stop(): void;
  interrupt(): void;
  close(): void;
};
