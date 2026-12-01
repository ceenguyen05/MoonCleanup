import {
  BufferGeometry,
  BufferAttribute,
  Mesh,
  MeshLambertMaterial,
  RepeatWrapping,
  TextureLoader,
} from "three/webgpu";

import rockUrl from "./crater-wall-rock.png?url";

// A distant crater wall for the flat worksite: two rings (near escarpment, highlands behind) that follow the camera.
//
// Visual review 2026-11-19b: the wall read as pale flat grey at noon and as smooth dark blobs at a low sun. Now:
//   - shape: broad massifs plus domain-warped, multi-octave ridge noise whose cells are long down the slope and short
//     along the ring, so spurs and gullies run downhill like real highland walls. Octaves at irregular cell counts and a
//     warp keep the spacing aperiodic: no regular V creases, so no lit / black zebra bands at ?tod=115 (the old cause
//     was one 131-cell fold every ~4 segments).
//   - normals: smooth (indexed) vertex normals of the real heightfield, with only a mild 30 % along-ring flatten as a
//     bevel, so a low sun picks out sunward spurs and leaves lee gullies dark.
//   - colour: darker regolith grey (linear ~0.04-0.07, below the clean-ground 0.42 and around the 0.058 grime albedo)
//     with a slight warm tint, brighter upper slopes and crests, darker gully floors, and fine per-vertex mottling.
//     No distance tint or haze: the far ring is the same rock as the near one.
//   - cost: ~61k triangles of vertex work, unlit by shadows, on a Lambert material (cheaper per pixel than the previous
//     standard material at roughness 1), so the net GPU cost at Low stays flat.
// Look pass 2026-11-20c (the band read as a smudgy dark grey): the per-vertex grain / fine mottling that the 10-15 m
// vertex spacing could not resolve (it interpolated into smudges) is gone; the tone is lighter and warmer, keyed to the
// regolith; the skyline has sharp summits, saddles and a jagged crest instead of one rolling line; a thin lit rim runs
// along every crest, and the far ring is a little lighter so the two skylines separate. Same mesh, same draw.

const SEGMENTS = 768;
const ROWS = 20;
/** Angular sectors of the index buffer: only the sectors inside the view's azimuth span are drawn (perf pass 2026-11-20). */
const SECTORS = 24;
const SECTOR_COLS = SEGMENTS / SECTORS;
const TRIS_PER_SECTOR_INDICES = 2 /* layers */ * ROWS * SECTOR_COLS * 6;
/** Rock-texture repeats per turn for each ring: integer (seamless), ~280 m per repeat at mid-slope radius. */
const UV_REPEATS = [35, 56] as const;

function hash(ix: number, iy: number, seed: number): number {
  const n = Math.sin(ix * 127.1 + iy * 269.5 + seed * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Value noise, periodic along the ring (`cells` per turn), open along `v`. */
function noise2(turn: number, v: number, cells: number, seed: number): number {
  const x = turn * cells;
  const i = Math.floor(x);
  const j = Math.floor(v);
  const tx = smooth(x - i);
  const ty = smooth(v - j);
  const i0 = ((i % cells) + cells) % cells;
  const i1 = (i0 + 1) % cells;
  const a = hash(i0, j, seed);
  const b = hash(i1, j, seed);
  const c = hash(i0, j + 1, seed);
  const d = hash(i1, j + 1, seed);
  return a + (b - a) * tx + (c - a + (a - b - c + d) * tx) * ty;
}

/** Rounded crest (not a V): sharp enough to read as a ridgeline, smooth enough for vertex normals to carry it. */
function ridge(n: number): number {
  const r = 1 - Math.abs(2 * n - 1);
  return r * r * (3 - 2 * r);
}

export function createCraterHorizon(): Mesh<BufferGeometry, MeshLambertMaterial> {
  const stride = SEGMENTS + 1;
  const vertices = 2 * (ROWS + 1) * stride;
  const positions = new BufferAttribute(new Float32Array(vertices * 3), 3);
  const colors = new BufferAttribute(new Float32Array(vertices * 3), 3);
  const uvs = new BufferAttribute(new Float32Array(vertices * 2), 2);
  const single = SECTORS * TRIS_PER_SECTOR_INDICES;
  const indices = new Uint16Array(single * 2);
  const offsets = Int32Array.from({ length: SECTORS }, (_, sector) => sector * TRIS_PER_SECTOR_INDICES);
  for (let layer = 0; layer < 2; layer++) {
    const start = layer * (ROWS + 1) * stride;
    const s0 = 17 + layer * 5;
    for (let row = 0; row <= ROWS; row++) {
      const slope = row / ROWS;
      for (let i = 0; i < SEGMENTS; i++) {
        const turn = i / SEGMENTS;
        const angle = turn * 2 * Math.PI;
        // Domain warp breaks up any regular ridge spacing.
        const warp =
          0.008 * (noise2(turn, slope * 1.6, 11, s0 + 1) - 0.5) + 0.003 * (noise2(turn, slope * 2.9, 47, s0 + 2) - 0.5);
        const t = turn + warp;
        const massif = noise2(t, 0.35 * layer, 9 + layer * 4, s0);
        // Spurs run down the slope (low v frequency) and curve with a sheared ring coordinate. Raising their v frequency
        // instead made closed pits (dark ovals at a low sun), so full-height folds are broken by an amplitude envelope
        // that fades a spur out mid-slope. Irregular cell counts; the ribs are offset so crests never line up.
        const shear = 0.01 * slope * (massif - 0.5);
        const spur = ridge(noise2(t + shear, slope * 0.8, 23 + layer * 6, s0 + 3));
        const rib = ridge(noise2(t + 0.37 - shear, slope * 1.4, 59 + layer * 8, s0 + 4));
        const envelope = 0.35 + 0.65 * noise2(t, slope * 2.2, 17 + layer * 2, s0 + 9);
        const scree = noise2(t, slope * 4.3, 97, s0 + 5);
        // Skyline: a few sharp summits (cubed ridge noise), saddles that notch the crest, and fine crest jag (only the top
        // rows move, so the slopes keep their spur / gully shading).
        const peak = ridge(noise2(t, 0.15 + layer * 0.5, 7 + layer * 5, s0 + 21)) ** 3;
        const saddle = smooth(Math.max(0, Math.min(1, noise2(t, 0.3, 31 + layer * 6, s0 + 24) * 2.4 - 1.5)));
        // Streak fix 2026-11-20d: the jag used 151 / 263 cells per turn (only ~5 / ~3 vertices per cell) at a fixed v, so
        // every top-row column ridged on its own, its normal swung left / right and a low side sun lit every other
        // column (thin vertical streaks hanging from the crest). Now <= 89 cells (8.6+ vertices per cell) and the noise
        // varies with height, so the crest jag is a resolved, rounded relief.
        const jag =
          (noise2(t, 0.5 + slope * 2.2, 61, s0 + 22) - 0.5) * 16 +
          (noise2(t, 0.7 + slope * 3.1, 89, s0 + 23) - 0.5) * 7 +
          ridge(scree) * 5;
        const summit =
          28 + massif ** 1.5 * 220 + peak * 84 + spur * 43 + rib * 17 + scree * 7 + layer * 118 - saddle * 30;
        const radius = 1250 + layer * 950 + slope * 610 - envelope * (40 * spur + 14 * rib);
        const relief = (envelope * (24 * spur + 12 * rib) + 9 * scree) * Math.sin(Math.PI * slope);
        const y = -185 + (summit + 185) * Math.pow(slope, 1.45 + 0.5 * spur) + relief + jag * slope ** 6;
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        const a = start + row * stride + i;
        positions.setXYZ(a, x, y, z);
        // Wrap-around UVs (2026-11-20d): u runs along the ring with an integer repeat count per layer (seamless at the
        // closing sector, ~280 m per repeat at mid-slope), v runs up the slope (horizontal run + rise). The old planar
        // (x + 0.41y, z - 0.73y) projection degenerated on near-vertical faces around azimuth ~119 deg and smeared the
        // rock texture into fibres.
        uvs.setXY(a, turn * UV_REPEATS[layer]!, (radius - 1250 + y) / 280);
        // Albedo: darker at the foot and in gullies, brighter on upper slopes and crests, fine mottling on top.
        // Downslope streaks (fresh bright ejecta / dark slumps) are long in `v`, narrow along the ring.
        // 83 cells (9+ vertices per cell; 173 left ~4 and aliased into column stripes).
        const streak = noise2(t, slope * 1.1, 83, s0 + 8) - 0.5;
        // Look pass 2026-11-20b: the lee wall read as one dark streaked band. Now broad tonal structure instead of
        // vertical streaks: warped horizontal strata (bedded ejecta layers), a lighter upper wall and crest rim, pale
        // dust-fall fans spilling down from the crest, and a darker talus foot. Mean albedo about as before.
        const warpY = 26 * (noise2(t, slope * 0.9, 13, s0 + 12) - 0.5) + 40 * massif;
        const bed = Math.sin((y + warpY) * 0.052);
        // Fine strata at an ~84 m period (was ~39 m against rows ~20-30 m apart: the vertex colours aliased into bands).
        const bedFine = Math.sin((y + warpY * 0.6) * 0.075 + scree * 2);
        const strata = smooth(0.5 + 0.5 * bed) - 0.5;
        const crest = smooth(Math.max(0, (slope - 0.74) / 0.26));
        const fan = smooth(Math.max(0, noise2(t, slope * 0.55, 29 + layer * 7, s0 + 11) * 1.6 - 0.6));
        const dustFall = fan * slope ** 0.7 * (1 - 0.4 * crest);
        const foot = (1 - slope) ** 2;
        // Thin lit rim along the crest (top ~2 rows): fresh, brighter crest rock catching the sun.
        const rimLine = smooth(Math.max(0, (slope - 0.88) / 0.12));
        const rock =
          (0.036 +
            0.014 * crest +
            0.02 * slope ** 1.4 +
            0.008 * spur +
            0.005 * rib -
            0.004 * (1 - spur) * Math.sin(Math.PI * slope) +
            0.005 * massif +
            0.003 * streak +
            0.01 * strata * (0.4 + 0.6 * slope) +
            0.003 * bedFine +
            0.012 * dustFall +
            0.022 * rimLine * (0.6 + 0.4 * peak + 0.3 * spur) -
            0.006 * foot) *
          (1 + 0.12 * layer);
        // Lavender near slopes give way to cooler blue highlands behind the worksite.
        colors.setXYZ(a, rock * (1.08 - layer * 0.12), rock * (1.02 + layer * 0.04), rock * (1.24 + layer * 0.28));
        if (i === 0) {
          // The closing edge shares the point in space, but its UV ends at the
          // final repeat. Interpolating back to zero smeared a whole column.
          const end = a + SEGMENTS;
          positions.copyAt(end, positions, a);
          colors.copyAt(end, colors, a);
          uvs.setXY(end, UV_REPEATS[layer]!, uvs.getY(a));
        }
        if (row === ROWS) continue;
        const sector = Math.floor(i / SECTOR_COLS);
        let k = offsets[sector]!;
        indices[k++] = a;
        indices[k++] = a + 1;
        indices[k++] = a + stride;
        indices[k++] = a + 1;
        indices[k++] = a + 1 + stride;
        indices[k++] = a + stride;
        offsets[sector] = k;
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", positions);
  geometry.setAttribute("color", colors);
  geometry.setAttribute("uv", uvs);
  geometry.setIndex(new BufferAttribute(indices.subarray(0, single), 1));
  geometry.computeVertexNormals();
  // Mild bevel: keep 70 % of each normal's tilt along the ring so a low sun still separates sunward and lee faces
  // without hard bands.
  const normal = geometry.getAttribute("normal");
  for (let first = 0; first < vertices; first += stride) {
    const end = first + SEGMENTS;
    const x = normal.getX(first) + normal.getX(end);
    const y = normal.getY(first) + normal.getY(end);
    const z = normal.getZ(first) + normal.getZ(end);
    const length = Math.hypot(x, y, z) || 1;
    normal.setXYZ(first, x / length, y / length, z / length);
    normal.setXYZ(end, x / length, y / length, z / length);
  }
  for (let k = 0; k < normal.count; k++) {
    const angle = ((k % stride) / SEGMENTS) * 2 * Math.PI;
    const tx = -Math.sin(angle);
    const tz = Math.cos(angle);
    let nx = normal.getX(k);
    let ny = normal.getY(k);
    let nz = normal.getZ(k);
    const along = (nx * tx + nz * tz) * 0.3;
    nx -= along * tx;
    nz -= along * tz;
    // Rim highlight (look pass 2026-11-20b): the upper wall's normals lean a little skyward so the lee side grades from a
    // lighter crest to a dark foot. Kept small (was 0.55 at the crest, 2026-11-20d): a strong push made N.L positive on
    // crest faces with the sun behind the wall, and every column whose normal swung sideways lit up as a streak.
    const slope = Math.floor((k % (stride * (ROWS + 1))) / stride) / ROWS;
    ny += 0.1 * slope + 0.16 * smooth(Math.max(0, (slope - 0.72) / 0.28));
    const len = Math.hypot(nx, ny, nz) || 1;
    normal.setXYZ(k, nx / len, ny / len, nz / len);
  }
  // Sector-ordered index buffer, stored twice so any run of sectors that wraps past the last one is still contiguous.
  indices.copyWithin(single, 0, single);
  geometry.setIndex(new BufferAttribute(indices, 1));
  const material = new MeshLambertMaterial({ vertexColors: true });
  if (typeof document !== "undefined") {
    const map = new TextureLoader().load(rockUrl);
    map.wrapS = map.wrapT = RepeatWrapping;
    material.map = map;
    // The map is a linear reflectance multiplier around 0.7.
    material.color.setScalar(1.4);
  }
  const mesh = new Mesh(geometry, material);
  mesh.name = "mc:distant-crater-wall";
  // The mesh follows the camera (dust-worksite), so its azimuth is the camera's. The wall is at the horizon, so the sectors
  // inside the frustum's azimuth span (diagonal half-FOV, widened by the camera pitch) cover everything visible. A steep
  // view up or down (or a non-perspective camera) draws the whole ring.
  const sectorRad = (2 * Math.PI) / SECTORS;
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    const range = geometry.drawRange;
    const persp = camera as { isPerspectiveCamera?: boolean; fov?: number; aspect?: number };
    const e = camera.matrixWorld.elements;
    const fx = -(e[8] ?? 0);
    const fy = -(e[9] ?? 0);
    const fz = -(e[10] ?? 1);
    const horiz = Math.hypot(fx, fz);
    if (persp.isPerspectiveCamera !== true || horiz < 1e-3) {
      range.start = 0;
      range.count = SECTORS * TRIS_PER_SECTOR_INDICES;
      return;
    }
    const tanV = Math.tan(((persp.fov ?? 60) * Math.PI) / 360);
    const tanH = tanV * (persp.aspect ?? 1.8);
    const halfDiag = Math.atan(Math.hypot(tanH, tanV)) + 0.08; // + margin for the wall's height and sector rounding
    const pitch = Math.abs(Math.atan2(fy, horiz));
    const cosPitch = Math.cos(pitch + 0.1);
    if (halfDiag + pitch + 0.1 >= Math.PI * 0.5 - 0.05 || cosPitch <= 0.05) {
      range.start = 0;
      range.count = SECTORS * TRIS_PER_SECTOR_INDICES;
      return;
    }
    const span = Math.min(Math.PI, Math.asin(Math.min(1, Math.sin(halfDiag) / cosPitch)));
    const centre = Math.atan2(fz, fx);
    const first = Math.floor((centre - span) / sectorRad);
    const last = Math.floor((centre + span) / sectorRad);
    const count = Math.min(SECTORS, last - first + 1);
    range.start = (((first % SECTORS) + SECTORS) % SECTORS) * TRIS_PER_SECTOR_INDICES;
    range.count = count * TRIS_PER_SECTOR_INDICES;
  };
  return mesh;
}
