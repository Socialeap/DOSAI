import type { HelloReviewView } from '../../contracts/hello-review';

export function openHelloDashboard(root: string, approve: (
  role: 'lead' | 'reviewer', assignment: string, digest: string, signal: AbortSignal,
) => Promise<string | null>): {
  getSnapshot(): HelloReviewView;
  start(): Promise<HelloReviewView>;
  stop(): HelloReviewView;
  close(): Promise<void>;
};
