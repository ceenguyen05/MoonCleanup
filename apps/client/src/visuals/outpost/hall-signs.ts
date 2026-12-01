// Sign art of CleanUp Crew HQ: one canvas atlas (exterior name boards, the four shop signs with icon + text, the shop screens)
// and the textured quads that use it. Internally lit, like the habitat nameboard: readable at noon and at night.

import { BufferAttribute, BufferGeometry, CanvasTexture, SRGBColorSpace } from "three/webgpu";
import type { BaseCounterKind } from "@moon-cleanup/game-data";
import type { Frame, V3 } from "./hall-builder";

/** Every word painted on the hall (localise here). */
export const HALL_SIGN_TEXT: HallSignText = {
  name: "CleanUp Crew HQ",
  number: "01",
  tagline: "OUTPOST BOREAL",
  yard: "Vehicle Yard",
  counters: {
    sweeper_rack: "Sweepers",
    upgrade_bench: "Upgrades",
    vehicle_bay: "Vehicles",
    promotions_board: "Promotions",
  },
};
export interface HallSignText {
  readonly name: string;
  readonly number: string;
  readonly tagline: string;
  readonly yard: string;
  readonly counters: Readonly<Record<BaseCounterKind, string>>;
}

export const COUNTER_KINDS: readonly BaseCounterKind[] = [
  "sweeper_rack",
  "upgrade_bench",
  "vehicle_bay",
  "promotions_board",
];

/** Accent of each shop (sRGB hex), shared by its sign, back wall, floor zone and lights. */
export const COUNTER_ACCENT: Readonly<Record<BaseCounterKind, number>> = {
  sweeper_rack: 0x1fa9a0,
  upgrade_bench: 0xe89a2c,
  vehicle_bay: 0x5fb2e6,
  promotions_board: 0xe9dcae,
};

const W = 1024;
const H = 1184;
/** Atlas rectangles in pixels: x, y (from the top), w, h. */
export const SIGN_RECTS = {
  board: [0, 0, 1024, 224],
  sweeper_rack: [0, 224, 512, 152],
  upgrade_bench: [512, 224, 512, 152],
  vehicle_bay: [0, 376, 512, 152],
  promotions_board: [512, 376, 512, 152],
  icon_sweeper_rack: [0, 528, 152, 152],
  icon_upgrade_bench: [152, 528, 152, 152],
  icon_vehicle_bay: [304, 528, 152, 152],
  icon_promotions_board: [456, 528, 152, 152],
  bay1: [608, 528, 136, 152],
  bay2: [744, 528, 136, 152],
  bay3: [880, 528, 136, 152],
  ranks: [0, 680, 512, 344],
  blueprint: [512, 680, 512, 344],
  yard: [0, 1024, 1024, 160],
} as const satisfies Record<string, readonly [number, number, number, number]>;
export type SignId = keyof typeof SIGN_RECTS;

/** Textured quads of the signs mesh (position + uv). */
export class SignBuilder {
  private readonly pos: number[] = [];
  private readonly uv: number[] = [];
  private readonly idx: number[] = [];

  get triangles(): number {
    return this.idx.length / 3;
  }

  /** Corners: bottom-left, bottom-right, top-right, top-left as the reader sees them. */
  face(id: SignId, bl: V3, br: V3, tr: V3, tl: V3): void {
    const [x, y, w, h] = SIGN_RECTS[id];
    const u0 = (x + 1) / W;
    const u1 = (x + w - 1) / W;
    const v0 = 1 - (y + h - 1) / H;
    const v1 = 1 - (y + 1) / H;
    const i = this.pos.length / 3;
    this.pos.push(...bl, ...br, ...tr, ...tl);
    this.uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  /** Wall-parallel sign, read from outside (`sign` 1) or from the hall centre (-1); `tilt` moves the top edge to the reader. */
  onFrame(
    id: SignId,
    f: Frame,
    t0: number,
    t1: number,
    y0: number,
    y1: number,
    d: number,
    sign: 1 | -1,
    tilt = 0,
  ): void {
    // t runs clockwise seen from above: to the reader's left from outside, to the right from inside.
    const l = sign === 1 ? t1 : t0;
    const r = sign === 1 ? t0 : t1;
    const top = d + sign * tilt;
    this.face(id, f.at(l, y0, d), f.at(r, y0, d), f.at(r, y1, top), f.at(l, y1, top));
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute("uv", new BufferAttribute(new Float32Array(this.uv), 2));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

const css = (hex: number): string => `#${hex.toString(16).padStart(6, "0")}`;
const INK = "#10252b";
const IVORY = "#edf0de";
const DEEP = "#193d47";
const FONT = "Arial, sans-serif";

type Ctx = CanvasRenderingContext2D;

/** Draws `text` at (x, baseline y) at `px`, shrunk to `maxW`. */
function fitText(c: Ctx, text: string, x: number, y: number, px: number, maxW: number): void {
  c.font = `bold ${px}px ${FONT}`;
  const w = c.measureText(text).width;
  if (w > maxW) c.font = `bold ${Math.floor((px * maxW) / w)}px ${FONT}`;
  c.fillText(text, x, y);
}

function poly(c: Ctx, pts: readonly (readonly [number, number])[]): void {
  c.beginPath();
  pts.forEach(([x, y], i) => (i === 0 ? c.moveTo(x, y) : c.lineTo(x, y)));
  c.closePath();
  c.fill();
}

function disc(c: Ctx, x: number, y: number, r: number, color: string): void {
  c.fillStyle = color;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
}

/** Upward chevron (apex at x, y). */
function chevron(c: Ctx, x: number, y: number, halfW: number, rise: number, thick: number): void {
  poly(c, [
    [x, y],
    [x + halfW, y + rise],
    [x + halfW, y + rise + thick],
    [x, y + thick],
    [x - halfW, y + rise + thick],
    [x - halfW, y + rise],
  ]);
}

/** Shop icon inside a 100-unit square at (x, y) scaled by `s`. */
function icon(c: Ctx, kind: BaseCounterKind, x: number, y: number, s: number, color: string, back: string): void {
  c.save();
  c.translate(x, y);
  c.scale(s, s);
  c.fillStyle = color;
  c.strokeStyle = color;
  if (kind === "sweeper_rack") {
    // Push broom: handle, head, bristles.
    c.translate(50, 50);
    c.rotate(-0.5);
    c.fillRect(-4, -52, 8, 62);
    c.fillRect(-32, 8, 64, 16);
    for (let i = 0; i < 6; i++) c.fillRect(-31 + i * 11, 28, 7, 22);
  } else if (kind === "upgrade_bench") {
    // Circuit tile with a rising arrow.
    c.lineWidth = 8;
    c.strokeRect(20, 20, 60, 60);
    for (let i = 0; i < 3; i++) {
      c.fillRect(30 + i * 17, 4, 7, 14);
      c.fillRect(30 + i * 17, 82, 7, 14);
      c.fillRect(4, 30 + i * 17, 14, 7);
      c.fillRect(82, 30 + i * 17, 14, 7);
    }
    poly(c, [
      [50, 29],
      [71, 52],
      [58, 52],
      [58, 70],
      [42, 70],
      [42, 52],
      [29, 52],
    ]);
  } else if (kind === "vehicle_bay") {
    // Rover in profile.
    poly(c, [
      [8, 60],
      [8, 44],
      [34, 40],
      [46, 20],
      [76, 20],
      [84, 42],
      [94, 46],
      [94, 60],
    ]);
    c.fillStyle = back;
    poly(c, [
      [47, 38],
      [53, 27],
      [70, 27],
      [74, 38],
    ]);
    for (const wx of [26, 74]) {
      disc(c, wx, 66, 20, back);
      disc(c, wx, 66, 15, color);
      disc(c, wx, 66, 6, back);
    }
  } else {
    // Star over two chevrons.
    c.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 26 : 11;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const px = 50 + r * Math.cos(a);
      const py = 28 + r * Math.sin(a);
      if (i === 0) c.moveTo(px, py);
      else c.lineTo(px, py);
    }
    c.closePath();
    c.fill();
    chevron(c, 50, 52, 38, 16, 12);
    chevron(c, 50, 72, 38, 16, 12);
  }
  c.restore();
}

/** The atlas, or null without a 2D canvas (tests). */
export function createHallSignAtlas(text: HallSignText = HALL_SIGN_TEXT): CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext("2d");
  if (!c) return null;
  // Exterior board: the name as large as the board allows, amber ends, tagline in Boreal's ice-blue band.
  c.fillStyle = DEEP;
  c.fillRect(0, 0, 1024, 224);
  c.fillStyle = "#d99a46";
  c.fillRect(0, 0, 22, 224);
  c.fillRect(1002, 0, 22, 224);
  c.textAlign = "center";
  c.fillStyle = IVORY;
  fitText(c, text.name, 512, 138, 150, 944);
  c.fillStyle = "#a9dcf5";
  c.fillRect(22, 166, 980, 58);
  c.fillStyle = INK;
  fitText(c, `${text.number}  ${text.tagline}`, 512, 210, 44, 900);
  c.textAlign = "left";
  // Shop signs and their icon tiles.
  for (const kind of COUNTER_KINDS) {
    const accent = css(COUNTER_ACCENT[kind]);
    const [x, y, w, h] = SIGN_RECTS[kind];
    c.fillStyle = accent;
    c.fillRect(x, y, w, h);
    c.fillStyle = INK;
    c.fillRect(x + 146, y + 8, w - 154, h - 16);
    icon(c, kind, x + 20, y + 22, 1.08, INK, accent);
    c.fillStyle = IVORY;
    fitText(c, text.counters[kind], x + 164, y + 98, 66, w - 188);
    const [ix, iy, iw, ih] = SIGN_RECTS[`icon_${kind}`];
    c.fillStyle = accent;
    c.fillRect(ix, iy, iw, ih);
    c.fillStyle = INK;
    c.fillRect(ix + 7, iy + 7, iw - 14, ih - 14);
    icon(c, kind, ix + 22, iy + 22, 1.08, accent, INK);
  }
  // Promotions board: a ladder of ranks climbing to a star.
  {
    const [x, y, w, h] = SIGN_RECTS.ranks;
    const gold = css(COUNTER_ACCENT.promotions_board);
    c.fillStyle = "#122a31";
    c.fillRect(x, y, w, h);
    c.strokeStyle = gold;
    c.lineWidth = 8;
    c.strokeRect(x + 8, y + 8, w - 16, h - 16);
    for (let i = 0; i < 5; i++) {
      const bx = x + 40 + i * 90;
      const bh = 50 + i * 38;
      c.fillStyle = i === 4 ? "#d99a46" : i % 2 === 0 ? "#1f6f74" : "#2a8a8c";
      c.fillRect(bx, y + h - 34 - bh, 74, bh);
      c.fillStyle = i === 4 ? INK : gold;
      for (let k = 0; k <= Math.min(i, 3); k++) chevron(c, bx + 37, y + h - 76 - k * 22, 25, 12, 10);
    }
    icon(c, "promotions_board", x + 40, y + 28, 1.1, "#ffd98a", "#122a31");
  }
  // Vehicle bay screen: a rover blueprint on a grid.
  {
    const [x, y, w, h] = SIGN_RECTS.blueprint;
    c.fillStyle = "#0c2a3c";
    c.fillRect(x, y, w, h);
    c.fillStyle = "rgba(120,190,235,0.28)";
    for (let i = 1; i < 16; i++) c.fillRect(x + (i * w) / 16, y, 2, h);
    for (let i = 1; i < 11; i++) c.fillRect(x, y + (i * h) / 11, w, 2);
    icon(c, "vehicle_bay", x + 120, y + 30, 2.7, "#9fd6ff", "#0c2a3c");
  }
  // Vehicle Yard board and the bay numbers.
  {
    const ice = css(COUNTER_ACCENT.vehicle_bay);
    const [x, y, w, h] = SIGN_RECTS.yard;
    c.fillStyle = DEEP;
    c.fillRect(x, y, w, h);
    c.fillStyle = ice;
    c.fillRect(x + 10, y + 10, 180, h - 20);
    icon(c, "vehicle_bay", x + 36, y + 14, 1.28, INK, ice);
    c.fillStyle = IVORY;
    fitText(c, text.yard, x + 224, y + 112, 104, 760);
    c.fillStyle = "#d99a46";
    c.fillRect(x + 224, y + 134, 780, 10);
    c.textAlign = "center";
    (["bay1", "bay2", "bay3"] as const).forEach((id, i) => {
      const [bx, by, bw, bh] = SIGN_RECTS[id];
      c.fillStyle = "#d99a46";
      c.fillRect(bx, by, bw, bh);
      c.fillStyle = INK;
      c.fillRect(bx + 8, by + 8, bw - 16, bh - 16);
      c.fillStyle = IVORY;
      fitText(c, String(i + 1), bx + bw / 2, by + 122, 130, bw - 30);
    });
    c.textAlign = "left";
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  map.name = "mc:boreal-hall-signs";
  return map;
}
