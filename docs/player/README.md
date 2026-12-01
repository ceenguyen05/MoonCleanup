# Clean The Moon! Player guide

Sources: key list from `apps/client/src/gameplay/input/bindings.ts` and the key constants in `apps/client/src/app/*-wiring.ts` and `apps/client/src/ui/**` (checked 2026-11-19). The root `README.md` is developer-facing; this file is for players. Common questions: [FAQ](FAQ.md).

## What the game is

A browser game about cleaning the Moon. You play a custodian on the lunar surface: sweep dust and debris, earn Lumens, upgrade tools, drive vehicles, set up robots and production machines, and grow your outpost. Play alone or with up to 6 players in a room. It runs in a desktop browser; the client uses WebGPU where available and falls back to WebGL2 (`?backend=webgl2` forces the fallback).

The game is in active development. Features in this guide are in the code; some may still be rough.

## Controls (default, keyboard and mouse)

All actions in the first table can be rebound in Settings > Controls. Keys are physical key positions, so they follow the key's place on a QWERTY layout.

| Action | Default |
| --- | --- |
| Move | W A S D or arrow keys |
| Jump | Space |
| Lope (faster bounding gait) | Left or Right Shift |
| Descend / touchdown | Left Ctrl |
| Use selected tool | Left mouse button |
| Tool secondary action | Right mouse button |
| Interact | E |
| Pick up / drop | X |
| Ballast | B |
| Lamp cycle | L (N also taps the lamp) |
| Previous / next tool | Q / Backquote (`) or mouse wheel up / down |
| Select tool slot 1 to 6 | 1 to 6 |
| Lane lock | F |
| Puck form | G |
| Seat switch (vehicles) | T |
| Camera: first / third person | V |
| Plot Card | C |

Other keys that are not rebindable in the table above:

| Feature | Key |
| --- | --- |
| Photo mode (toggle) | F2 |
| Survey Globe (M survey) | M |
| Beacon Run panel | J (only once you have placed at least two beacons and no menu is open) |
| Relay Pad travel (on a pad; also in the Travel panel, T) | F4 |
| Outpost Recall | U |
| Get in / out of a vehicle | E (Interact) |
| Shift Roster | R |
| Quick chat | Enter |
| Ping | Minus (-) |
| Motor pool | P |
| DOT Handbook | H |
| Robot card | Y |
| Machine card | ] (right bracket) |
| Program and Docket screens | 8 and 9 |
| Spot check and track requisition | 7 and 0 |
| Building (Assembly Gun) | PageUp / PageDown rotate, = snap, Tab browse, Delete reclaim, / move, Backspace recolour |
| Close a panel | Esc |

Gamepad (standard mapping): A jump, B descend, X interact, Y puck form, LB / RB previous / next tool, LT secondary, RT primary, L3 lope, R3 lane lock, D-pad up Plot Card (tap) or camera (hold), D-pad down ballast, D-pad left pick up / drop, D-pad right lamp, View button seat switch. The Menu (Start) button is reserved for pause.

Turn on "key hints" in Settings > Accessibility to see the current key for the main actions in Settings and the photo panel.

## Solo and co-op

- Solo is the main mode. It runs in your browser with no server needed for play.
- Co-op rooms hold 1 to 6 players. Joining a room needs the game server.
- Co-op is secondary to solo and can feel laggy, especially on the free server tier (see Known limits).

## Saves and sync

- Progress saves on your device (browser storage) automatically.
- If the server is reachable, a copy is also saved to the cloud under a guest account. The save chip shows one of: Saved on this device, Saving to cloud, Saved to cloud, Offline (saved here), Choose a copy, or Cloud save paused.
- If this device and the cloud hold different progress, the game asks which copy to keep (Settings also lets you choose later).
- If browser storage is full or blocked you get a warning. With storage unavailable, progress is lost when the tab closes.
- Clearing site data for the game erases the local copy; the cloud copy is the safety net.

## Accessibility options

Settings > Accessibility (stored on your device):

- Colour-blind palette: off, protanopia, deuteranopia, tritanopia.
- Larger text: 100%, 125%, 150%, 200%.
- High-contrast HUD.
- Key hints on or off.
- HUD scale and reduce motion (in Settings).
- Captions for sounds (stored under the captions setting; text sizes up to 200% are in the design).
- Language selection (locale setting).
- Rebindable controls, including gamepad.

## Photo mode

Press F2 to enter, Esc or F2 to leave. Inside: W A S D / Space / C or Ctrl fly, Shift fast, X slow, mouse look, wheel zoom, O switch fly and orbit, Q / E dolly while orbiting, H hide the HUD, G grid, R reset camera, Enter capture.

## Brightside FM

An in-world radio with a list of original synthesised tracks. Use the radio chip on the HUD or Settings > Volume to tune in or out, skip tracks and set the radio volume. It is off until you tune in.

## Known limits

- The multiplayer server runs on a free Render service. After idle time it sleeps, and the first connection can take up to about a minute to wake it. Solo play does not wait for it.
- Free-tier co-op can lag; solo is tuned first.
- Memory-only local servers lose co-op progress on restart (developer setup only).
- Rough edges are expected while the build-first plan finishes; the game is verified in a final pass.
