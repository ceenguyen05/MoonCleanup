# photo

Photo mode: detached free-fly / free-orbit camera, lens + exposure + depth-of-field, filters, Cinematic tweak, native-DPR PNG download.

- Toggle: `PHOTO_MODE_KEY` = `F2` (gameplay/input/bindings.ts). In photo mode: WASD/arrows + Space up + C/Ctrl down, Shift fast, X slow, mouse look (pointer lock or drag), wheel = vFOV (15..90), O fly/orbit, Q/E orbit dolly, H hide HUD, G grid, R reset camera, Enter capture, Esc/F2 leave.
- Hook: `installPhotoMode({ registered, ... })` in app/boot.ts wraps the `animation` slot (free camera runs after gameplay wrote the camera, before visuals/terrain read it) and the `ui` slot (a pending capture is saved right after render presented, same task).
- Online: the sim never pauses; the avatar gets no input (`InputState.setSuspended`). Solo pauses only if `pauseSoloSim` is set.
- Stages: `PhotoStages` (TSL) installed through `renderer.setPipelineStages` on entry and removed on exit (restores `baseStages()` or none). Exposure +-2 EV and DoF (three `dof`) in the hdr stage, grade/vignette in the display stage; all sliders are uniforms. Entry pins render scale 1 and turns dynamic resolution off; exit restores both.
- Capture: renders one frame at the native DPR (capped at 8192 px edge), `canvas.toBlob` in the same task, download `clean-the-moon-YYYYMMDD-HHMMSS.png`, then restores the DPR.
- UI contract: `PhotoApi` (photo-api.ts: `getState`, `subscribe`, `hudHidden()`, actions incl. `setMode/setVfovDeg/setExposureEv/setDofStrength/setFocusDistanceM/setCinematic/setPauseSolo/resetCamera`). `createPhotoUiAdapter(api)` implements the UI's `PhotoUiPort`; boot binds it to `uiModule.photoPort`. While the HUD is hidden `<html data-photo-hide-hud>` is set (and `data-photo-mode` while active) for CSS.
- Limits: keyboard/mouse only (no gamepad), camera roams <= 400 m from where it started, no terrain collision.
