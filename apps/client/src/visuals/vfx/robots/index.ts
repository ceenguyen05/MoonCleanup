// Robot visuals barrel.
//
// Integrator hookup (view layer, `robot-views.ts`):
//   const views = new RobotViews();            // add `views.group` to the scene
//   await views.load();                        // once; caches one parsed GLB per kind (or `registerScene`)
//   per frame: fill a reused `RobotViewState[]` from sim readouts (interpolated with frame.alpha) and call
//   views.setViewer(cam.x, cam.y, cam.z); views.update(states, frame.dt, count);
//   `views.isReady(kind)` tells whether to hide a stand-in; `views.dispose()` on teardown.
//
// RobotViewState fields: id (stable entity id), kind ("sandpiper" | "plover" | "albatross" | "roost" | "nest" |
//   "bale_chute"), x/y/z (ground point under the robot), yaw (rad, ignored when `orient` quaternion {x,y,z,w} is given),
//   speed (m/s), state ("idle" | "working" | "charging" | "full" | "blocked"), fill01 (crop / nest heap 0..1),
//   baleVisible (albatross carrying; bale_chute bale in transit), lampsOn, flying + altitude (albatross only, metres).
export * from "./robot-kits";
export * from "./robot-views";
