/* eslint-disable no-undef, no-empty -- runs inside the browser page context (injected scripts) */
(() => {
  const log = (window.__gpuCalls = []);
  const wrap = (proto, name, desc) => {
    const o = proto[name];
    if (!o) return;
    proto[name] = function (...a) {
      const t = performance.now();
      const r = o.apply(this, a);
      const d = performance.now() - t;
      let info = "";
      try {
        info = desc ? desc(a) : "";
      } catch {}
      log.push([Math.round(t), +d.toFixed(1), name, info]);
      return r;
    };
  };
  const D = GPUDevice.prototype;
  wrap(
    D,
    "createTexture",
    (a) =>
      `${a[0].size?.width ?? a[0].size?.[0]}x${a[0].size?.height ?? a[0].size?.[1]}x${a[0].size?.depthOrArrayLayers ?? a[0].size?.[2] ?? 1} ${a[0].format} mips=${a[0].mipLevelCount ?? 1} "${a[0].label ?? ""}"`,
  );
  wrap(D, "createBuffer", (a) => `${a[0].size} "${a[0].label ?? ""}"`);
  wrap(D, "createRenderPipeline", (a) => `"${a[0].label ?? ""}"`);
  wrap(D, "createRenderPipelineAsync", (a) => `"${a[0].label ?? ""}"`);
  wrap(D, "createComputePipeline", (a) => `"${a[0].label ?? ""}"`);
  wrap(D, "createShaderModule", (a) => `"${a[0].label ?? ""}" len=${a[0].code?.length}`);
  wrap(D, "createBindGroup", () => "");
  const Q = GPUQueue.prototype;
  wrap(Q, "writeTexture", (a) => `${a[2]?.length ?? a[1]?.byteLength}`);
  wrap(Q, "writeBuffer", (a) => `${a[3]?.byteLength ?? a[2]?.byteLength}`);
  wrap(Q, "copyExternalImageToTexture", () => "");
  wrap(Q, "submit", (a) => `${a[0].length}`);
  wrap(GPUCanvasContext.prototype, "getCurrentTexture", () => "");
})();
