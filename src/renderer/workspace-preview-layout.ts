import type { WorkspacePreview } from '../contracts/workspace-preview';
import { workspaceStations } from './workspace-status';

// World coordinates are shared by all four camera presets.
export const workAreas = {
  [workspaceStations.lead.id]: { name: 'Lead desk', accent: '#78dec5', x: -102, z: 64 },
  [workspaceStations.reviewer.id]: { name: 'Review booth', accent: '#d2a1eb', x: 63, z: -100 },
  researcher: { name: 'Research study', accent: '#f2bd7d', x: -208, z: -66 },
  designer: { name: 'Design bench', accent: '#b5b9f7', x: -64, z: -207 },
  planner: { name: 'Planning table', accent: '#adce8e', x: 100, z: 100 },
} as const;
export type WorkAreaId = keyof typeof workAreas;

const presets = {
  2: { x: -20, z: -18, scale: 1.56 },
  3: { x: -45, z: -31, scale: 1.40 },
  4: { x: -52, z: -58, scale: 1.30 },
  5: { x: -40, z: -46, scale: 1.20 },
} as const;

export type LayoutSize = keyof typeof presets;
export type Viewpoint = { readonly x: number; readonly z: number; readonly scale: number };

export function previewLayout(roster: WorkspacePreview) {
  const size: LayoutSize = roster.agents.length === 3 ? 5 : roster.agents.length === 2 ? 4
    : roster.agents.length === 1 ? 3 : 2;
  return {
    size,
    camera: presets[size],
    areas: [workspaceStations.lead.id, workspaceStations.reviewer.id, ...roster.agents.map(agent => agent.id)],
  };
}

export function cameraBetween(from: Viewpoint, to: Viewpoint, step: number): Viewpoint {
  return {
    x: from.x + (to.x - from.x) * step,
    z: from.z + (to.z - from.z) * step,
    scale: from.scale + (to.scale - from.scale) * step,
  };
}
