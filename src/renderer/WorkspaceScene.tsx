import { useLayoutEffect, useRef } from 'react';
import type { WorkspacePreview } from '../contracts/workspace-preview';
import { cameraBetween, previewLayout, type WorkAreaId } from './workspace-preview-layout';
import { paintWorkspace, sceneHeight, sceneWidth, type AreaTarget, type SceneFrame } from './workspace-preview-render';

const duration = 680;
const frameScale = 2;

export function WorkspaceScene({ roster, selected, onSelect }: {
  readonly roster: WorkspacePreview;
  readonly selected: WorkAreaId;
  readonly onSelect: (id: WorkAreaId) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const visible = useRef<SceneFrame>(undefined);
  const targets = useRef<readonly AreaTarget[]>([]);

  useLayoutEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d', { alpha: false });
    if (!element || !context) return;
    const surface = element;
    const painter = context;
    context.setTransform(frameScale, 0, 0, frameScale, 0, 0);
    const { areas, camera } = previewLayout(roster);
    const offline = new Set(roster.agents.filter(agent => !agent.connected).map(agent => agent.id));
    const previous = visible.current;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let request = 0;

    function paint(step: number) {
      const growth: Partial<Record<WorkAreaId, number>> = {};
      for (const id of areas) {
        const start = previous ? previous.growth[id] ?? 0 : 1;
        growth[id] = start + (1 - start) * step;
      }
      const frame = {
        camera: previous ? cameraBetween(previous.camera, camera, step) : camera,
        growth,
      };
      visible.current = frame;
      targets.current = paintWorkspace(painter, frame, areas, selected, offline);
    }

    if (motion.matches || !previous || areas.every(id => previous.growth[id] === 1)) {
      element.dataset.motion = 'settled';
      paint(1);
      return;
    }

    element.dataset.motion = 'growing';
    const started = performance.now();
    paint(0);
    function advance(now: number) {
      const progress = motion.matches ? 1 : Math.min((now - started) / duration, 1);
      paint(1 - (1 - progress) ** 3);
      if (progress < 1) request = requestAnimationFrame(advance);
      else surface.dataset.motion = 'settled';
    }
    request = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(request);
  }, [roster, selected]);

  return (
    <canvas ref={canvas} className="preview-canvas" width={sceneWidth * frameScale} height={sceneHeight * frameScale}
      aria-hidden="true" onClick={event => {
        const bounds = event.currentTarget.getBoundingClientRect();
        const x = (event.clientX - bounds.left) * sceneWidth / bounds.width;
        const y = (event.clientY - bounds.top) * sceneHeight / bounds.height;
        let distance = 72;
        let nearest: WorkAreaId | undefined;
        for (const { id, center, label } of targets.current) {
          const delta = Math.min(Math.hypot(x - center[0], y - center[1]), Math.hypot(x - label[0], y - label[1]));
          if (delta < distance) {
            distance = delta;
            nearest = id;
          }
        }
        if (nearest) onSelect(nearest);
      }} />
  );
}
