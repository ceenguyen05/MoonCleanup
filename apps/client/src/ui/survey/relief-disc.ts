import reliefUrl from "./lunar-relief.png?url";
import type { GlobeView } from "./globe-model";

let source: Promise<ImageData> | undefined;

export function loadLunarRelief(): Promise<ImageData> {
  return (source ??= (async () => {
    const image = new Image();
    image.src = reliefUrl;
    await image.decode();
    const atlas = document.createElement("canvas");
    atlas.width = image.width;
    atlas.height = image.height;
    const ctx = atlas.getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, image.width, image.height);
  })().catch((error: unknown) => {
    source = undefined;
    throw error;
  }));
}

/** Redraw only on rotation or resize. Dust and site updates reuse this bitmap. */
export class ReliefDisc {
  readonly canvas = document.createElement("canvas");
  private frame?: ImageData;
  private yaw = NaN;
  private pitch = NaN;

  constructor(private readonly atlas: ImageData) {}

  render(view: GlobeView, diameter: number): HTMLCanvasElement {
    if (this.canvas.width === diameter && view.yaw === this.yaw && view.pitch === this.pitch) return this.canvas;
    this.yaw = view.yaw;
    this.pitch = view.pitch;
    if (this.canvas.width !== diameter || this.canvas.height !== diameter)
      this.canvas.width = this.canvas.height = diameter;
    const ctx = this.canvas.getContext("2d")!;
    if (this.frame?.width !== diameter) this.frame = ctx.createImageData(diameter, diameter);
    const frame = this.frame;
    const { data, width, height } = this.atlas;
    const cy = Math.cos(view.yaw),
      sy = Math.sin(view.yaw);
    const cp = Math.cos(view.pitch),
      sp = Math.sin(view.pitch);
    const half = diameter / 2;
    for (let row = 0; row < diameter; row++) {
      const up = (half - row - 0.5) / half;
      const span = Math.sqrt(Math.max(0, 1 - up * up)) * half;
      for (let col = Math.max(0, Math.ceil(half - span - 0.5)); col < half + span - 0.5; col++) {
        const right = (col + 0.5 - half) / half;
        const depth = Math.sqrt(Math.max(0, 1 - right * right - up * up));
        const z1 = depth * cp - up * sp;
        const lat = Math.asin(Math.max(-1, Math.min(1, up * cp + depth * sp)));
        const lon = Math.atan2(right * cy + z1 * sy, z1 * cy - right * sy);
        const u = (lon / (2 * Math.PI) + 0.5) * width - 0.5;
        const v = Math.max(0, Math.min(height - 1, (0.5 - lat / Math.PI) * height - 0.5));
        const x = Math.floor(u),
          y = Math.floor(v);
        const a = (x + width) % width,
          b = (a + 1) % width;
        const top = y * width,
          bottom = Math.min(height - 1, y + 1) * width;
        const fx = u - x,
          fy = v - y;
        const t = data[4 * (top + a)]! * (1 - fx) + data[4 * (top + b)]! * fx;
        const s = data[4 * (bottom + a)]! * (1 - fx) + data[4 * (bottom + b)]! * fx;
        const light = 0.66 + depth * 0.34 + up * 0.11 - right * 0.15;
        const tone = (t + (s - t) * fy) * light;
        const i = 4 * (row * diameter + col);
        frame.data[i] = tone * 0.99;
        frame.data[i + 1] = tone;
        frame.data[i + 2] = tone * 1.04;
        frame.data[i + 3] = 255;
      }
    }
    ctx.putImageData(frame, 0, 0);
    return this.canvas;
  }
}
