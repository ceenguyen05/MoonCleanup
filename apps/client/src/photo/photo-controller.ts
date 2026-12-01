// Photo mode controller: detaches the camera from the gameplay rig, drives it from keyboard / mouse, installs the
// photo post stages, and saves a native-DPR PNG. Two hook points in the frame (see index.ts `installPhotoMode`):
//
//   after "animation" (so after gameplay wrote the camera, before visuals / terrain read it)  ->  step()
//   at the start of "ui" (after render presented, same task, so the canvas still holds the frame)  ->  afterRender()
//
// Online rooms: nothing in the sim pauses; the avatar just receives no input while photo mode is on. Solo may pause the
// sim (state.pauseSoloSim). All of it is a no-op while photo mode is off: one boolean read per frame.

import type { FrameInfo, ModuleContext } from "@moon-cleanup/shared";
import type { PerspectiveCamera } from "three/webgpu";
import type { PipelineStages, RenderRendererService, RenderServices, SceneRoots } from "../render";
import { PhotoApi, type PhotoFilter, type PhotoPreset } from "./photo-api";
import { downloadBlob } from "./capture";
import {
  captureDpr,
  clampVfovDeg,
  lookScale,
  PhotoRig,
  PHOTO_VFOV_DEFAULT_DEG,
  zoomVfov,
  type PhotoMove,
} from "./photo-math";
import { cinematicGrade, PHOTO_GRADES, PhotoStages } from "./photo-stage";

/** Key that toggles photo mode (see gameplay/input/bindings.ts `PHOTO_MODE_KEY`). */
export interface PhotoControllerOptions {
  readonly win: Window;
  /** The pointer-lock / click target (the render stage). */
  readonly stage: HTMLElement;
  readonly toggleKey: string;
  /** Suspends or resumes gameplay input (`InputState.setSuspended`); null when no gameplay input exists (no photo mode). */
  readonly setInputSuspended: ((on: boolean) => void) | null;
  /** Extra gate: menus closed, a shift running. */
  readonly canEnter: () => boolean;
  /** Solo sim pause control (null online or in scenes without a host). */
  readonly sim?: {
    readonly isSolo: () => boolean;
    readonly pause: () => void;
    readonly resume: () => void;
  } | null;
  /** Stages to put back on exit (the game's own post chain, if one is installed); default none. */
  readonly baseStages?: () => PipelineStages | null;
  readonly api?: PhotoApi;
}

const MOUSE_RAD_PER_PX = 0.0022;
const DOLLY_RATE = 6; // orbit distance wheel-units per second of Q / E
const SWALLOW_NOT: RegExp = /^F\d{1,2}$/;

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

export class PhotoController {
  readonly api: PhotoApi;
  readonly rig = new PhotoRig();

  private readonly o: PhotoControllerOptions;
  private renderer: RenderRendererService | null = null;
  private roots: SceneRoots | null = null;
  private camera: PerspectiveCamera | null = null;
  private stages: PhotoStages | null = null;
  private active = false;
  private savedFov = 60;
  private savedScale = 1;
  private savedDynres = false;
  private simPaused = false;
  private captureArmed = false;
  private captureRestoreDpr = 0;
  private attached = false;
  private offApi: (() => void) | null = null;

  private readonly keys = new Set<string>();
  private lookDx = 0;
  private lookDy = 0;
  private wheel = 0;
  private dragging = 0;
  private lastFilter: PhotoFilter | "" = "";

  private readonly eye = new Float64Array(3);
  private readonly fwd = new Float64Array(3);
  private readonly up = new Float64Array(3);
  private readonly move: PhotoMove = { forward: 0, right: 0, up: 0, fast: false, slow: false };

  constructor(options: PhotoControllerOptions) {
    this.o = options;
    this.api = options.api ?? new PhotoApi();
    this.api.canEnter = () => this.ready && options.canEnter() && options.setInputSuspended !== null;
  }

  private get ready(): boolean {
    return this.renderer !== null && this.renderer.renderer !== null && this.camera !== null;
  }

  /** Called with the module context after render has initialised. */
  attach(ctx: ModuleContext<RenderServices>): void {
    const services = ctx.services;
    if (!services.has("renderer") || !services.has("sceneRoots")) return;
    this.renderer = services.get("renderer");
    this.roots = services.get("sceneRoots");
    this.camera = this.roots.camera;
    if (this.attached) return;
    this.attached = true;
    const w = this.o.win;
    w.addEventListener("keydown", this.onKeyDown, true);
    w.addEventListener("keyup", this.onKeyUp, true);
    w.addEventListener("mousemove", this.onMouseMove, true);
    w.addEventListener("mousedown", this.onMouseDown, true);
    w.addEventListener("mouseup", this.onMouseUp, true);
    w.addEventListener("wheel", this.onWheel, { capture: true, passive: false });
    w.addEventListener("blur", this.onBlur);
    this.offApi = this.api.subscribe(this.syncHudAttr);
  }

  /** After gameplay and animation: enter / leave, move the free camera over the game's. */
  step(frame: FrameInfo): void {
    const want = this.api.getState().active;
    if (want !== this.active) {
      if (want) this.enter();
      else this.exit();
    }
    if (!this.active) return;
    const camera = this.camera;
    if (camera === null || this.roots === null) return;
    const state = this.api.getState();
    this.o.setInputSuspended?.(true); // a menu closing must not hand the avatar the keys back

    // Requests from the API.
    const preset = this.api.consumePreset();
    if (preset !== null) this.applyPreset(preset);
    if (this.api.consumeReset()) this.rig.reset();
    if (this.rig.mode !== state.mode) this.rig.setMode(state.mode);

    // Look and wheel zoom.
    const k = MOUSE_RAD_PER_PX * lookScale(state.vfovDeg);
    if (this.lookDx !== 0 || this.lookDy !== 0) this.rig.look(this.lookDx * k, -this.lookDy * k);
    this.lookDx = 0;
    this.lookDy = 0;
    let vfov = state.vfovDeg;
    if (this.wheel !== 0) {
      vfov = zoomVfov(vfov, this.wheel);
      this.wheel = 0;
      this.api.nudgeVfov(vfov);
    }

    // Move.
    const keys = this.keys;
    const m = this.move;
    m.forward = (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0) - (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0);
    m.right =
      (keys.has("KeyD") || keys.has("ArrowRight") ? 1 : 0) - (keys.has("KeyA") || keys.has("ArrowLeft") ? 1 : 0);
    m.up = (keys.has("Space") ? 1 : 0) - (keys.has("KeyC") || keys.has("ControlLeft") ? 1 : 0);
    m.fast = keys.has("ShiftLeft") || keys.has("ShiftRight");
    m.slow = keys.has("KeyX");
    this.rig.step(m, frame.dt);
    if (state.mode === "orbit") {
      const dolly = (keys.has("KeyE") ? 1 : 0) - (keys.has("KeyQ") ? 1 : 0);
      if (dolly !== 0) this.rig.dolly(dolly * DOLLY_RATE * frame.dt * 100);
    }

    // Write the camera.
    this.rig.eye(this.eye);
    this.rig.forward(this.fwd);
    this.rig.upInto(this.up);
    camera.position.set(this.eye[0]!, this.eye[1]!, this.eye[2]!);
    camera.up.set(this.up[0]!, this.up[1]!, this.up[2]!);
    camera.lookAt(this.eye[0]! + this.fwd[0]!, this.eye[1]! + this.fwd[1]!, this.eye[2]! + this.fwd[2]!);
    if (camera.fov !== vfov) {
      camera.fov = vfov;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();

    // Lens / grade uniforms.
    const stages = this.stages;
    if (stages !== null) {
      stages.setExposureGain(Math.pow(2, state.exposureEv));
      stages.setDof(state.dofStrength, state.focusDistanceM, state.cinematic);
      stages.setGrade(cinematicGrade(PHOTO_GRADES[state.filter] ?? PHOTO_GRADES["none"]!, state.cinematic));
    }

    // Solo pause follows the flag.
    const sim = this.o.sim;
    if (sim !== null && sim !== undefined) {
      const wantPause = state.pauseSoloSim && sim.isSolo();
      if (wantPause && !this.simPaused) {
        sim.pause();
        this.simPaused = true;
      } else if (!wantPause && this.simPaused) {
        sim.resume();
        this.simPaused = false;
      }
    }

    // Capture: render this frame at the native pixel ratio; `afterRender` reads the canvas.
    if (this.api.consumeCapture()) this.armCapture();
  }

  /** Right after render (same task): save the frame if one was armed. */
  afterRender(): void {
    if (!this.captureArmed) return;
    this.captureArmed = false;
    const renderer = this.renderer;
    const canvas = renderer?.canvas ?? null;
    const restore = (): void => this.restoreDpr();
    if (canvas === null) {
      restore();
      this.api.finishCapture("No canvas to capture");
      return;
    }
    try {
      canvas.toBlob((blob) => {
        if (blob === null) {
          this.api.finishCapture("Could not encode the photo");
          return;
        }
        downloadBlob(this.o.win, blob, new Date());
        this.api.finishCapture(null);
      }, "image/png");
    } catch (e) {
      this.api.finishCapture(e instanceof Error ? e.message : "Capture failed");
    }
    // The bitmap was taken synchronously by toBlob; put the normal pixel ratio back for the next frame.
    restore();
  }

  dispose(): void {
    if (this.active) this.exit();
    if (this.attached) {
      const w = this.o.win;
      w.removeEventListener("keydown", this.onKeyDown, true);
      w.removeEventListener("keyup", this.onKeyUp, true);
      w.removeEventListener("mousemove", this.onMouseMove, true);
      w.removeEventListener("mousedown", this.onMouseDown, true);
      w.removeEventListener("mouseup", this.onMouseUp, true);
      w.removeEventListener("wheel", this.onWheel, true);
      w.removeEventListener("blur", this.onBlur);
      this.attached = false;
    }
    this.offApi?.();
    this.offApi = null;
    this.o.win.document.documentElement.removeAttribute("data-photo-hide-hud");
    this.stages?.dispose();
    this.stages = null;
    this.renderer = null;
    this.roots = null;
    this.camera = null;
  }

  // ---- enter / exit ---------------------------------------------------------------------------------------------

  private enter(): void {
    const camera = this.camera;
    const renderer = this.renderer;
    if (camera === null || renderer === null) {
      this.api.setActive(false);
      return;
    }
    this.active = true;
    camera.updateMatrixWorld();
    const f = this.fwd;
    // Camera forward is -Z of its world matrix.
    const e = camera.matrixWorld.elements;
    f[0] = -e[8]!;
    f[1] = -e[9]!;
    f[2] = -e[10]!;
    this.eye[0] = camera.position.x;
    this.eye[1] = camera.position.y;
    this.eye[2] = camera.position.z;
    this.up[0] = camera.up.x;
    this.up[1] = camera.up.y;
    this.up[2] = camera.up.z;
    this.rig.begin(this.eye, f, this.up);
    this.savedFov = camera.fov;
    // The lens starts where the game's was (clamped to the photo range).
    this.api.nudgeVfov(clampVfovDeg(camera.fov || PHOTO_VFOV_DEFAULT_DEG));
    this.api.setMode("fly");
    this.keys.clear();
    this.lookDx = this.lookDy = this.wheel = 0;

    this.savedScale = renderer.renderScale;
    this.savedDynres = renderer.dynamicResolution.enabled;
    renderer.setDynamicResolution(false);
    renderer.setRenderScale(1);

    this.stages ??= new PhotoStages();
    renderer.setPipelineStages(this.stages.stages);
    this.lastFilter = "";
    this.o.setInputSuspended?.(true);
    this.syncHudAttr();
  }

  private exit(): void {
    this.active = false;
    const renderer = this.renderer;
    const camera = this.camera;
    if (this.captureArmed) {
      this.captureArmed = false;
      this.restoreDpr();
      this.api.finishCapture("Photo mode closed");
    }
    if (this.simPaused) {
      this.o.sim?.resume();
      this.simPaused = false;
    }
    if (renderer !== null) {
      renderer.setPipelineStages(this.o.baseStages?.() ?? null);
      renderer.setRenderScale(this.savedScale);
      if (this.savedDynres) renderer.setDynamicResolution(true);
    }
    if (camera !== null) {
      camera.fov = this.savedFov;
      camera.updateProjectionMatrix();
    }
    this.keys.clear();
    this.lookDx = this.lookDy = this.wheel = 0;
    this.dragging = 0;
    this.o.setInputSuspended?.(false);
    this.syncHudAttr();
  }

  private readonly syncHudAttr = (): void => {
    const el = this.o.win.document.documentElement;
    if (this.api.hudHidden()) el.setAttribute("data-photo-hide-hud", "1");
    else el.removeAttribute("data-photo-hide-hud");
    el.toggleAttribute("data-photo-mode", this.api.getState().active);
  };

  // ---- capture --------------------------------------------------------------------------------------------------

  private armCapture(): void {
    const r = this.renderer;
    const host = r?.renderer ?? null;
    if (r === null || host === null) {
      this.api.finishCapture("Renderer not ready");
      return;
    }
    const vp = r.viewport;
    const dpr = captureDpr(this.o.win.devicePixelRatio, vp.dpr, vp.widthCssPx, vp.heightCssPx);
    this.captureRestoreDpr = vp.dpr;
    if (dpr > vp.dpr + 1e-3) {
      host.setPixelRatio(dpr);
      host.setSize(vp.widthCssPx, vp.heightCssPx, false);
    }
    this.captureArmed = true;
  }

  private restoreDpr(): void {
    const r = this.renderer;
    const host = r?.renderer ?? null;
    if (r === null || host === null || this.captureRestoreDpr === 0) return;
    const vp = r.viewport;
    if (host.getPixelRatio() !== this.captureRestoreDpr) {
      host.setPixelRatio(this.captureRestoreDpr);
      host.setSize(vp.widthCssPx, vp.heightCssPx, false);
    }
    this.captureRestoreDpr = 0;
  }

  // ---- presets --------------------------------------------------------------------------------------------------

  private applyPreset(preset: PhotoPreset): void {
    const api = this.api;
    const s = api.getState();
    switch (preset) {
      case "free":
        api.applyLens(PHOTO_VFOV_DEFAULT_DEG, 0, 0, s.focusDistanceM);
        break;
      case "wide":
        api.applyLens(75, 0, 0, s.focusDistanceM);
        break;
      case "portrait":
        api.applyLens(35, 0, 0.6, 4);
        break;
      case "telephoto":
        api.applyLens(18, 0, 0.5, 30);
        break;
      case "earthrise":
        api.applyLens(22, -0.5, 0, s.focusDistanceM);
        this.aimAtEarth();
        break;
    }
  }

  private readonly tmpDir = new Float64Array(3);

  /** Aims at the Earth disk when it is above the local horizon, else a low horizon shot. Not per-frame. */
  private aimAtEarth(): void {
    const camera = this.camera;
    const scene = this.roots?.scene;
    if (camera === null || scene === undefined) return;
    this.rig.setMode("fly");
    const earth = scene.getObjectByName("mc:earth");
    const d = this.tmpDir;
    this.rig.upInto(this.up);
    if (earth !== undefined) {
      earth.updateWorldMatrix(true, false);
      const m = earth.matrixWorld.elements;
      d[0] = m[12]! - camera.position.x;
      d[1] = m[13]! - camera.position.y;
      d[2] = m[14]! - camera.position.z;
      const l = Math.hypot(d[0]!, d[1]!, d[2]!);
      if (l > 1e-6) {
        const elev = (d[0]! * this.up[0]! + d[1]! * this.up[1]! + d[2]! * this.up[2]!) / l;
        if (elev > 0.01) {
          this.rig.aimAt(d);
          return;
        }
      }
    }
    // No visible Earth: keep heading, pitch up 12 degrees above the horizon.
    this.rig.look(0, 0);
    this.rig.pitch = (12 * Math.PI) / 180;
  }

  // ---- DOM events -----------------------------------------------------------------------------------------------

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    const code = e.code;
    if (isEditable(e.target)) return;
    if (!this.active) {
      if (code !== this.o.toggleKey || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.defaultPrevented) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.api.toggle();
      return;
    }
    if (e.metaKey || (e.altKey && code !== "AltLeft")) return;
    if (code === this.o.toggleKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) this.api.setActive(false);
      return;
    }
    if (SWALLOW_NOT.test(code)) return; // F3 perf HUD and the browser's own F-keys keep working
    if (e.ctrlKey && code !== "ControlLeft") return; // browser shortcuts (Ctrl+S ...)
    e.preventDefault();
    e.stopImmediatePropagation();
    this.keys.add(code);
    if (e.repeat) return;
    const api = this.api;
    const s = api.getState();
    switch (code) {
      case "Escape":
        api.setActive(false);
        break;
      case "Enter":
      case "NumpadEnter":
        api.capture();
        break;
      case "KeyH":
        api.setHideHud(!s.hideHud);
        break;
      case "KeyG":
        api.setGrid(s.grid === "off" ? "thirds" : "off");
        break;
      case "KeyO":
        api.setMode(s.mode === "fly" ? "orbit" : "fly");
        break;
      case "KeyR":
        api.resetCamera();
        break;
      default:
        break;
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (this.keys.size > 0) this.keys.delete(e.code); // never swallowed: the game must see its own key-ups
  };

  private overStage(target: EventTarget | null): boolean {
    if (target === null) return false;
    if (target === this.o.stage) return true;
    return (target as { tagName?: unknown }).tagName === "CANVAS";
  }

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (!this.active) return;
    const locked = this.o.win.document.pointerLockElement !== null;
    if (!locked && this.dragging === 0) return;
    this.lookDx += e.movementX;
    this.lookDy += e.movementY;
    e.stopPropagation();
  };

  private readonly onMouseDown = (e: MouseEvent): void => {
    if (!this.active || !this.overStage(e.target)) return;
    this.dragging |= 1 << e.button;
    e.stopPropagation(); // the game's click must not swing a tool or re-lock the cursor
  };

  private readonly onMouseUp = (e: MouseEvent): void => {
    this.dragging &= ~(1 << e.button);
  };

  private readonly onWheel = (e: WheelEvent): void => {
    if (!this.active || !this.overStage(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    this.wheel += e.deltaY;
  };

  private readonly onBlur = (): void => {
    this.keys.clear();
    this.dragging = 0;
  };
}
