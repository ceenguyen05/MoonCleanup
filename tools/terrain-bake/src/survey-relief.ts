// Rebuild the Survey Globe's cartographic basemap from the shipped Moon.
// pnpm --filter @moon-cleanup/terrain-bake exec tsx src/survey-relief.ts
import { readFile, writeFile } from "node:fs/promises";
import { HeightCube } from "@moon-cleanup/world";
import { decodeHeightCube } from "./cubemap/codec";
import { encodeGreyPng } from "./png";

const terrain = new URL("../../../assets/terrain/", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("manifest.json", terrain), "utf8")) as {
  outputs: Record<string, { file: string }>;
};
const raw = decodeHeightCube(await readFile(new URL(manifest.outputs["height-cube-1024"]!.file, terrain)));
const cube = new HeightCube(new Uint16Array(raw.data).buffer, raw);
const width = 1536;
const height = width / 2;
const pixels = new Uint8Array(width * height);
for (let row = 0; row < height; row++) {
  const lat = Math.PI * (0.5 - (row + 0.5) / height);
  const y = Math.sin(lat);
  const ring = Math.cos(lat);
  for (let col = 0; col < width; col++) {
    const lon = 2 * Math.PI * ((col + 0.5) / width - 0.5);
    const x = ring * Math.sin(lon);
    const z = ring * Math.cos(lon);
    const h = cube.sampleXYZ(x, y, z);
    // Fixed raking light in world space. Sampling directions on both sides
    // of each point also keeps the shaded relief continuous across cube faces.
    const delta = cube.sampleXYZ(x - 0.0025, y + 0.0015, z + 0.002) - cube.sampleXYZ(x + 0.0025, y - 0.0015, z - 0.002);
    pixels[row * width + col] = Math.round(Math.max(31, Math.min(221, 116 + h * 1.2 - 53 * Math.tanh(delta * 0.7))));
  }
}
await writeFile(
  new URL("../../../apps/client/src/ui/survey/lunar-relief.png", import.meta.url),
  encodeGreyPng(width, height, pixels),
);
