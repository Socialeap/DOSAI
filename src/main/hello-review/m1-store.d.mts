import type { M1HelloView } from '../../contracts/hello-review';

export function openM1Dashboard(root: string, approve: (
  assignment: string, digest: string, signal: AbortSignal,
) => Promise<string | null>): {
  getM1(): M1HelloView;
  sendM1(): Promise<M1HelloView>;
  stopM1(): M1HelloView;
  interrupt(): void;
  close(): void;
};
