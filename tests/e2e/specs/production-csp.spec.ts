import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";
import { basisWorkerAsset } from "../../../apps/client/vite/basis-worker";

const clientRequire = createRequire(new URL("../../../apps/client/package.json", import.meta.url));
const binary = readFileSync(clientRequire.resolve("three/examples/jsm/libs/basis/basis_transcoder.wasm"));
const directory = new URL("../../../apps/client/public/assets/characters/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("manifest.json", directory), "utf8"));
const glb = readFileSync(new URL(manifest.assets.custodian_suit.file, directory));
const jsonLength = glb.readUInt32LE(12);
const model = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength));
const image = model.images.find((entry: { mimeType: string }) => entry.mimeType === "image/ktx2");
const view = model.bufferViews[image.bufferView];
const start = 28 + jsonLength + (view.byteOffset ?? 0);
const texture = glb.subarray(start, start + view.byteLength);
const vercel = JSON.parse(readFileSync(new URL("../../../vercel.json", import.meta.url), "utf8")) as {
  headers: { source: string; headers: { key: string; value: string }[] }[];
};

test("the page forbids string compilation and the isolated worker decodes the suit atlas", async ({ page }) => {
  const asset = basisWorkerAsset();
  const pageRule = vercel.headers.find((rule) => rule.source.startsWith("/((?!workers/basis/"))!;
  const workerRule = vercel.headers.find((rule) => rule.source.startsWith("/workers/basis/:digest"))!;
  const policy = (rule: typeof pageRule) =>
    Object.fromEntries(rule.headers.map((header) => [header.key, header.value]));
  expect(policy(pageRule)["Content-Security-Policy"]).not.toContain("'unsafe-eval'");
  expect(policy(workerRule)["Content-Security-Policy"]).toContain("connect-src 'none'");
  await page.route("https://csp.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/" + asset.fileName) {
      await route.fulfill({ headers: policy(workerRule), contentType: "text/javascript", body: asset.body });
    } else if (path === "/basis.wasm" || path === "/suit.ktx2") {
      await route.fulfill({ contentType: "application/octet-stream", body: path === "/basis.wasm" ? binary : texture });
    } else {
      await route.fulfill({
        headers: policy(pageRule),
        contentType: "text/html",
        body: "<title>Decoder check</title>",
      });
    }
  });
  await page.goto("https://csp.test/");
  const result = await page.evaluate(async (fileName) => {
    const read = async (url: string) => (await fetch(url)).arrayBuffer();
    const [wasm, buffer] = await Promise.all([read("/basis.wasm"), read("/suit.ktx2")]);
    const worker = new Worker("/" + fileName);
    try {
      return await new Promise<number[]>((resolve, reject) => {
        worker.onerror = (e) => reject(new Error(e.message));
        worker.onmessage = ({ data }) =>
          data.type === "transcode" ? resolve([data.data.width, data.data.height]) : reject(new Error(data.error));
        worker.postMessage({ type: "init", config: {}, transcoderBinary: wasm }, [wasm]);
        worker.postMessage({ type: "transcode", id: 1, buffer }, [buffer]);
      });
    } finally {
      worker.terminate();
    }
  }, asset.fileName);
  expect(result).toEqual([texture.readUInt32LE(20), texture.readUInt32LE(24)]);
});
