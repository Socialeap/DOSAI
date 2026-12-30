export const demoAgentIds = ['researcher', 'designer', 'planner'] as const;
export type DemoAgentId = (typeof demoAgentIds)[number];

export interface DemoStation {
  readonly id: DemoAgentId;
  readonly connected: boolean;
}

export interface WorkspacePreview {
  readonly version: 1;
  readonly agents: readonly DemoStation[];
}

export interface WorkspacePreviewBridge {
  getSnapshot(): Promise<WorkspacePreview>;
  join(id: DemoAgentId): Promise<WorkspacePreview>;
  setConnected(id: DemoAgentId, connected: boolean): Promise<WorkspacePreview>;
  reset(): Promise<WorkspacePreview>;
}

export function isDemoAgentId(value: unknown): value is DemoAgentId {
  return demoAgentIds.some(id => id === value);
}
