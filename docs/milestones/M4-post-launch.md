# M4 — optional post-launch backlog

> **Priority note (owner 2026-11-13): solo first.** Because of this direction, the core of Offline Solo now ships in M1 via [ADR-0031](../adr/0031-local-first-solo.md) (Web Worker `RoomSim`, IndexedDB checkpoint queue, sync on reconnect). Still optional in M4: fully offline play without ever contacting the server, and account-less save export/import.

Not part of core reference-parity acceptance. Cee may choose later: offline-only Solo remainder (see note), Moonlet worlds,
mobile/touch, account linking, events, extra content or custom progression systems. No code/contracts/tasks until selected.
Current scope: [scope tiers](../design/scope-tiers.md); existing core systems remain M1/M2 requirements.

## M4 selected: crisp, smooth, Moon Sweepers-faithful (owner 2026-11-19)

Owner selected all four areas after the build wave: animation and feel, visual fidelity, gameplay and mechanics, load time and smoothness. Target: 60 fps on an Intel UHD 620 laptop at Medium, solo first, on the Vercel build. Tasks are cut after the end pass (verify, perf, security), ordered by fps and fidelity gain.

**Visuals and realism:** long low-sun crater shadows and better rim lighting; no-drag dust that kicks up and settles, with persistent trails; tool and suit wear materials and refined Earthshine and sunrise glints; visible clean/dirty gradient with a satisfying swept edge; anti-aliasing and sharpening that stay cheap on UHD 620.

**Animation and feel:** weighty low-gravity hop and lope with landing dust puffs; sweeping that follows the stroke with recoil and suction feedback; vehicle suspension bounce; robot idle and working animations; camera easing and small impact shake.

**Gameplay and mechanics:** Beacon Run trick points (air time, slides) and best-time ghosts; rotating Contracts with escalating goals; deeper tool and vehicle upgrade trees and swappable attachments; light hazards (micrometeor showers, suit-power drain); achievements and codex; real suit.warning and power.brownout events; Survey Globe, fly-to and Relay inspector.

**Smoothness and load:** shader pre-warm to remove first-use hitches; dynamic resolution with one default look; background world streaming; memory and GC spike trimming; asset compression (KTX2, meshopt, LODs) and lazy-loaded rare UI.

**Polish:** layered footstep and tool sounds; snappier menu transitions; clearer pickup feedback on the HUD.

Still optional and unselected: Moonlet worlds, mobile/touch, account linking, events.
