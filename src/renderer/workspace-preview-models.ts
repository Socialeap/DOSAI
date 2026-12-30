import type { WorkAreaId } from './workspace-preview-layout';

export type Point = readonly [x: number, y: number, z: number];
export type Face = Readonly<{ points: readonly Point[]; color: string; glow?: string }>;
type Finish = readonly [top: string, right: string, front: string];

const walnut: Finish = ['#bc895c', '#775039', '#935f40'];
const oak: Finish = ['#ddb588', '#9d704d', '#b48259'];
const darkWood: Finish = ['#7e5945', '#433028', '#624432'];
const graphite: Finish = ['#485767', '#202733', '#334252'];
const chair: Finish = ['#647779', '#33464b', '#4f6568'];
const plum: Finish = ['#856478', '#483044', '#67475d'];
const cushion: Finish = ['#ab8297', '#69465c', '#8b6279'];
const lavender: Finish = ['#737796', '#383e59', '#545972'];
const sage: Finish = ['#a7aa73', '#555b39', '#777e50'];
const paper: Finish = ['#f1d8ac', '#c19d7a', '#d9bc98'];
const brass: Finish = ['#d6b171', '#8c6543', '#b38b59'];
const bookColors: readonly Finish[] = [paper, plum, sage, graphite, brass];

export function box(
  mesh: Face[], x: number, y: number, z: number, width: number, height: number, depth: number, finish: Finish,
): void {
  const left = x - width / 2, right = x + width / 2;
  const back = z - depth / 2, front = z + depth / 2;
  const top = y + height;
  mesh.push(
    { points: [[left, top, back], [right, top, back], [right, top, front], [left, top, front]], color: finish[0] },
    { points: [[right, y, back], [right, top, back], [right, top, front], [right, y, front]], color: finish[1] },
    { points: [[left, y, front], [left, top, front], [right, top, front], [right, y, front]], color: finish[2] },
  );
}

function cylinder(mesh: Face[], x: number, y: number, z: number, radius: number, height: number, finish: Finish) {
  const ring = Array.from({ length: 12 }, (_, i): Point =>
    [x + Math.cos(i * Math.PI / 6) * radius, y + height, z + Math.sin(i * Math.PI / 6) * radius]);
  mesh.push({ points: ring, color: finish[0] });
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length]!;
    if (a[0] + b[0] - 2 * x + a[2] + b[2] - 2 * z < 0) continue;
    mesh.push({
      points: [a, b, [b[0], y, b[2]], [a[0], y, a[2]]],
      color: a[0] + b[0] - 2 * x > a[2] + b[2] - 2 * z ? finish[1] : finish[2],
    });
  }
}

function table(mesh: Face[], x: number, z: number, width: number, depth: number, finish: Finish, height = 26) {
  for (const dx of [-width / 2 + 5, width / 2 - 5]) {
    for (const dz of [-depth / 2 + 5, depth / 2 - 5]) box(mesh, x + dx, 0, z + dz, 4, height, 4, finish);
  }
  box(mesh, x, height, z, width, 3, depth, finish);
}

function seat(mesh: Face[], x: number, z: number, finish: Finish, withBack = true) {
  table(mesh, x, z, 22, 22, graphite, 10);
  box(mesh, x, 12, z, 23, 5, 22, finish);
  if (withBack) box(mesh, x, 16, z + 9, 23, 20, 5, finish);
}

function lamp(mesh: Face[], x: number, y: number, z: number, height = 17) {
  cylinder(mesh, x, y, z, 6, 2, brass);
  cylinder(mesh, x, y + 2, z, 1.3, height, brass);
  cylinder(mesh, x, y + height, z, 6, 5, brass);
  mesh.push({
    points: [[x - 3.7, y + height + 1, z + 5], [x + 3.7, y + height + 1, z + 5],
      [x + 3.7, y + height + 4, z + 5], [x - 3.7, y + height + 4, z + 5]],
    color: '#ffe5a3', glow: '#ffcd76',
  });
}

function plant(mesh: Face[], x: number, y: number, z: number, scale = 1) {
  cylinder(mesh, x, y, z, 7 * scale, 11 * scale, ['#b8a28c', '#655446', '#8e7868']);
  const leaves = [
    [-10, 26, -7, '#617d4d'], [7, 30, -8, '#789354'], [-8, 23, 8, '#6d8c63'],
    [10, 24, 5, '#90a768'], [2, 37, 1, '#78935e'],
  ] as const;
  for (const [dx, h, dz, color] of leaves) {
    mesh.push({
      points: [[x, y + 9 * scale, z], [x + (dx * .5 - 4) * scale, y + h * .72 * scale, z + dz * .5 * scale],
        [x + dx * scale, y + h * scale, z + dz * scale],
        [x + (dx * .68 + 4) * scale, y + h * .77 * scale, z + (dz * .65 + 3) * scale]],
      color,
    });
  }
}

function screen(mesh: Face[], x: number, y: number, z: number, tint: string, width = 36, height = 22) {
  box(mesh, x, y, z, 11, 1.5, 9, graphite);
  box(mesh, x, y + 1, z - 2, 4, 6, 4, graphite);
  box(mesh, x, y + 6, z - 4, width, height, 3.5, graphite);
  const x0 = x - width / 2 + 2, x1 = x + width / 2 - 2, fy = y + 8, ty = y + height + 4, fz = z - 2.2;
  mesh.push({ points: [[x0, fy, fz], [x1, fy, fz], [x1, ty, fz], [x0, ty, fz]], color: tint, glow: tint });
  mesh.push({
    points: [[x0, fy, fz + .06], [x1, fy, fz + .06], [x1, y + height - 1, fz + .06],
      [x + 1, y + 12, fz + .06], [x0, y + 14, fz + .06]],
    color: '#2b3e55',
  });
}

function books(mesh: Face[], x: number, y: number, z: number, count: number) {
  for (let i = 0; i < count; i++) {
    box(mesh, x + i * 4.5, y, z, 3.8, 9 + (i % 3) * 2, 7, bookColors[i % bookColors.length]!);
  }
}

const lead: Face[] = [];
box(lead, 0, 0, -39, 104, 2, 4, darkWood);
for (let i = -44; i <= 44; i += 5.5) box(lead, i, 2, -39, 2.2, 44, 2.5, darkWood);
box(lead, 0, .05, 12, 82, .65, 59, ['#555c64', '#333941', '#353e46']);
table(lead, 0, -13, 82, 31, oak);
box(lead, 31, 2, -14, 15, 24, 25, walnut);
for (const y of [8, 15, 21]) box(lead, 31, y, -.9, 10, 1, 1.5, oak);
screen(lead, 0, 29, -17, '#72cdbe', 42, 26);
box(lead, -4, 29, -4, 22, 1.6, 7, graphite);
for (let i = -13; i < 6; i += 2) box(lead, i, 30.6, -4, 1, .1, 3, chair);
lamp(lead, -30, 29, -18);
seat(lead, -1, 17, chair);
plant(lead, -48, 0, 6, 1.25);

const review: Face[] = [];
box(review, 0, 0, -42, 108, 56, 7, plum);
box(review, -51, 0, -13, 7, 55, 57, plum);
for (let x = -44; x <= 46; x += 12) box(review, x, 2, -38.3, 1.3, 52, .8, cushion);
box(review, -29, 1, -4, 25, 13, 57, plum);
box(review, -28, 14, -4, 24, 6, 56, cushion);
box(review, -40, 17, -4, 6, 19, 57, cushion);
box(review, 27, 1, -25, 35, 13, 23, plum);
box(review, 27, 14, -25, 35, 5, 23, cushion);
box(review, 28, 17, -35, 35, 17, 6, cushion);
table(review, 13, 7, 45, 37, oak, 24);
lamp(review, 20, 27, -1, 12);
box(review, 7, 27, 10, 15, 2, 10, paper);
plant(review, -45, 0, 34, .94);

const research: Face[] = [];
box(research, -6, 0, -38, 100, 59, 9, darkWood);
for (const y of [11, 26, 41, 56]) {
  box(research, -6, y, -30, 100, 2.5, 9, walnut);
  if (y < 50) books(research, -48 + y % 5, y + 2.5, -29, 11);
}
for (const x of [-55, -7, 42]) box(research, x, 0, -30, 3, 60, 11, walnut);
table(research, 18, 4, 57, 25, oak);
lamp(research, 38, 29, -1);
box(research, 8, 29, 4, 22, 1.6, 13, paper);
seat(research, 16, 29, walnut);
plant(research, -40, 0, 19, 1.2);

const design: Face[] = [];
for (let x = -41; x <= 43; x += 14) box(design, x, 0, -36, 13.5, x < 0 ? 51 : 46, 7, lavender);
table(design, 9, -9, 72, 30, lavender);
screen(design, 13, 29, -12, '#9395df', 47, 24);
box(design, -17, 30, -8, 14, 1, 11, paper);
for (let x = 1; x <= 26; x += 5) box(design, x, 30, 2, 2, 1.2, 1.7, chair);
seat(design, 13, 21, lavender, false);
cylinder(design, -45, 0, -11, 8, 23, lavender);
for (const x of [-48, -42]) cylinder(design, x, 17, -11, 2.6, 14, paper);
plant(design, -44, 0, 23, .78);

const plan: Face[] = [];
box(plan, 0, .05, 2, 85, .65, 63, ['#656758', '#343c33', '#444a40']);
table(plan, 0, 0, 77, 33, sage, 23);
box(plan, -4, 26, -2, 30, 1, 17, paper);
for (const x of [-23, 21]) {
  seat(plan, x, 31, sage, false);
  box(plan, x, 26, 6, 8, 1, 7, oak);
}
cylinder(plan, 31, 26, -7, 4, 5, darkWood);
plant(plan, -48, 0, -14, 1.34);
plant(plan, 46, 0, 8, 1.1);

export const workshopModels: Readonly<Record<WorkAreaId, readonly Face[]>> = {
  'local-lead': lead,
  'gemma-reviewer': review,
  researcher: research,
  designer: design,
  planner: plan,
};
