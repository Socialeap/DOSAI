import { workAreas, type Viewpoint, type WorkAreaId } from './workspace-preview-layout';
import { workshopModels, type Face, type Point } from './workspace-preview-models';

export const sceneWidth = 900;
export const sceneHeight = 635;

type PlanePoint = readonly [x: number, z: number];
type ScreenPoint = readonly [x: number, y: number];

export interface SceneFrame {
  readonly camera: Viewpoint;
  readonly growth: Readonly<Partial<Record<WorkAreaId, number>>>;
}

export interface AreaTarget {
  readonly id: WorkAreaId;
  readonly center: ScreenPoint;
  readonly label: ScreenPoint;
}

const tile: readonly PlanePoint[] = [
  [-58, -56], [58, -56], [66, -48], [66, 48], [58, 56], [-58, 56], [-66, 48], [-66, -48],
];

const reach = ([x, y, z]: Point) => (x + z) * .612 + y * .5;

function project(camera: Viewpoint, [x, y, z]: Point): ScreenPoint {
  const dx = x - camera.x, dz = z - camera.z;
  return [
    sceneWidth / 2 + (dx - dz) * .7071 * camera.scale,
    sceneHeight * .51 + ((dx + dz) * .3536 - y * .866) * camera.scale,
  ];
}

function polygon(context: CanvasRenderingContext2D, points: readonly ScreenPoint[]) {
  const [first, ...rest] = points;
  if (!first) return;
  context.beginPath();
  context.moveTo(...first);
  for (const point of rest) context.lineTo(...point);
  context.closePath();
}

function footprint(points: readonly PlanePoint[]): PlanePoint[] {
  const ordered = points.slice().sort(([ax, az], [bx, bz]) => ax - bx || az - bz);
  function chain(source: PlanePoint[]) {
    const path: PlanePoint[] = [];
    for (const point of source) {
      while (path.length > 1) {
        const [ax, az] = path.at(-2)!;
        const [bx, bz] = path.at(-1)!;
        if ((bx - ax) * (point[1] - az) - (bz - az) * (point[0] - ax) > 0) break;
        path.pop();
      }
      path.push(point);
    }
    return path.slice(0, -1);
  }
  return [...chain(ordered), ...chain(ordered.reverse())];
}

function slab(
  context: CanvasRenderingContext2D, camera: Viewpoint, rim: readonly PlanePoint[],
  y: number, height: number, top: string, side: string,
) {
  for (const [index, a] of rim.entries()) {
    const b = rim[(index + 1) % rim.length]!;
    if (b[1] - a[1] - b[0] + a[0] <= 0) continue;
    polygon(context, [
      project(camera, [a[0], y, a[1]]), project(camera, [b[0], y, b[1]]),
      project(camera, [b[0], y - height, b[1]]), project(camera, [a[0], y - height, a[1]]),
    ]);
    context.fillStyle = side;
    context.fill();
    context.strokeStyle = '#111923';
    context.lineWidth = 1;
    context.stroke();
  }
  polygon(context, rim.map(([x, z]) => project(camera, [x, y, z])));
  context.fillStyle = top;
  context.fill();
}

function floor(context: CanvasRenderingContext2D, snapshot: SceneFrame, areas: readonly WorkAreaId[]) {
  const camera = snapshot.camera;
  const rim = footprint(areas.flatMap(id => {
    const area = workAreas[id];
    // Grow the new span out of the common aisle. Existing pads stay pinned.
    const t = snapshot.growth[id] ?? 1;
    const x = area.x * t, z = area.z * t;
    return [[-78, -68], [78, -68], [78, 68], [-78, 68]].map(([dx, dz]): PlanePoint =>
      [x + dx! * t, z + dz! * t]);
  }));
  context.save();
  context.shadowColor = '#02050bc9';
  context.shadowBlur = 37;
  context.shadowOffsetY = 21;
  polygon(context, rim.map(([x, z]) => project(camera, [x, -24, z])));
  context.fillStyle = '#080d16';
  context.fill();
  context.restore();
  slab(context, camera, rim, -9, 16, '#333b4b', '#1b2332');
  context.strokeStyle = '#596274';
  context.lineWidth = 1.2;
  context.stroke();
  context.save();
  context.clip();
  const light = context.createLinearGradient(0, 0, sceneWidth, sceneHeight);
  light.addColorStop(0, '#7a6b5420');
  light.addColorStop(.6, '#a2adcc0a');
  light.addColorStop(1, '#0e252e55');
  context.fillStyle = light;
  context.fillRect(0, 0, sceneWidth, sceneHeight);
  context.strokeStyle = '#171e2f72';
  context.lineWidth = 1;
  context.beginPath();
  for (let n = -300; n <= 300; n += 38) {
    context.moveTo(...project(camera, [n, -8.9, -300]));
    context.lineTo(...project(camera, [n, -8.9, 300]));
    context.moveTo(...project(camera, [-300, -8.9, n]));
    context.lineTo(...project(camera, [300, -8.9, n]));
  }
  context.stroke();
  context.restore();
}

function paintedFace(context: CanvasRenderingContext2D, camera: Viewpoint, face: Face) {
  polygon(context, face.points.map(point => project(camera, point)));
  if (face.glow) {
    context.shadowColor = face.glow;
    context.shadowBlur = 9 * camera.scale;
  }
  context.fillStyle = face.color;
  context.fill();
  context.shadowBlur = 0;
}

export function paintWorkspace(
  context: CanvasRenderingContext2D, frame: SceneFrame, areas: readonly WorkAreaId[],
  selected: WorkAreaId, offline: ReadonlySet<WorkAreaId>,
): AreaTarget[] {
  const { camera } = frame;
  const background = context.createRadialGradient(435, 290, 36, 435, 290, 610);
  background.addColorStop(0, '#20273c');
  background.addColorStop(.56, '#141b2d');
  background.addColorStop(1, '#0c1220');
  context.fillStyle = background;
  context.fillRect(0, 0, sceneWidth, sceneHeight);
  floor(context, frame, areas);

  const ordered = areas.slice().sort((a, b) => {
    const first = workAreas[a], second = workAreas[b];
    return first.x + first.z - second.x - second.z;
  });
  const targets: AreaTarget[] = [];
  const labels: Array<{ id: WorkAreaId; x: number; y: number }> = [];
  for (const id of ordered) {
    const { x, z, accent } = workAreas[id];
    const progress = frame.growth[id] ?? 1;
    if (progress < .02) continue;
    const lift = (1 - progress) * 28;
    const disconnected = offline.has(id);
    const tileRim = tile.map(([dx, dz]): PlanePoint => [x + dx, z + dz]);
    context.save();
    context.globalAlpha = progress * (disconnected ? .72 : 1);
    slab(context, camera, tileRim, lift, 8, '#444a57', '#293443');
    polygon(context, tileRim.map(([u, v]) => project(camera, [x + (u - x) * .92, lift + .1, z + (v - z) * .92])));
    context.fillStyle = '#3a414f';
    context.fill();
    context.strokeStyle = accent;
    context.lineWidth = id === selected ? 3 : 1.4;
    if (disconnected) context.setLineDash([6, 5]);
    else {
      context.shadowColor = accent;
      context.shadowBlur = id === selected ? 13 : 5;
    }
    context.stroke();
    context.restore();

    context.save();
    context.globalAlpha = progress * (disconnected ? .69 : 1);
    const faces = workshopModels[id].map(face => ({
      ...face,
      points: face.points.map(([dx, y, dz]): Point => [x + dx, y + lift, z + dz]),
    }));
    const depth = (face: Face) => face.points.reduce((sum, point) => sum + reach(point), 0) / face.points.length;
    faces.sort((a, b) => depth(a) - depth(b));
    for (const face of faces) paintedFace(context, camera, face);
    context.restore();
    // The back bays sit behind the lead and reviewer, so their labels clear the foreground models.
    const label = id === 'researcher' || id === 'designer'
      ? project(camera, [x - 12, lift + (id === 'researcher' ? 72 : 63), z - 24])
      : project(camera, [x + 45, lift, z + 43]);
    targets.push({ id, center: project(camera, [x, 22 + lift, z]), label });
    const [sx, sy] = label;
    labels.push({ id, x: sx, y: sy });
  }

  context.font = '600 13px system-ui';
  context.textBaseline = 'middle';
  for (const { id, x, y } of labels) {
    const { name, accent } = workAreas[id];
    const text = offline.has(id) ? `${name} · Offline` : name;
    const width = context.measureText(text).width + 31;
    context.globalAlpha = frame.growth[id] ?? 1;
    context.beginPath();
    context.roundRect(x - width / 2, y - 13, width, 25, 7);
    context.fillStyle = '#111821ef';
    context.fill();
    context.strokeStyle = id === selected ? accent : '#505b70';
    context.lineWidth = 1;
    context.stroke();
    context.fillStyle = offline.has(id) ? '#b6beca' : accent;
    context.beginPath();
    context.arc(x - width / 2 + 10, y - .5, 2.6, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = '#f3f4f7';
    context.fillText(text, x - width / 2 + 19, y - .5);
  }
  context.globalAlpha = 1;
  return targets;
}
