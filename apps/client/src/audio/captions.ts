// Sound caption text (audio-direction section 9): one short line per captioned cue. `onCaption(id)` fires when a captioned
// cue starts while captions are on; the UI looks the text up here. Loop cues are subtitle-only: they caption once at start
// (no repeat per loop cycle) and never need a sound-effect icon. Cues not listed here are never captioned.

import type { AudioCueId } from "@moon-cleanup/shared";

/** Caption text by cue id. Short, lowercase-first sound descriptions in square brackets. */
export const CAPTION_TEXT: Readonly<Partial<Record<AudioCueId, string>>> = {
  // Alerts and feedback (v1)
  "cell.near_full": "[Cell nearly full]",
  "cell.full": "[Cell full]",
  "railshot.charge": "[Railshot charging]",
  "railshot.away": "[Railshot away]",
  "robot.alert": "[Robot alert]",
  "robot.plot_done": "[Plot finished]",
  "plot.stamp": "[Inspector's stamp]",
  "dot.bloop": "[DOT speaking]",
  "ui.reject": "[Rejected]",
  // Suit gear and travel (one-shots)
  "suit.ballast_on": "[Ballast soles locked]",
  "suit.ballast_off": "[Ballast soles released]",
  "suit.visor_on": "[Visor on]",
  "suit.visor_off": "[Visor off]",
  "suit.power_low": "[Suit power low]",
  "suit.power_brownout": "[Suit power empty]",
  "suit.power_restored": "[Suit power restored]",
  "travel.whoosh": "[Relay jump]",
  "travel.arrive": "[Arrived]",
  "travel.cancel": "[Travel cancelled]",
  "survey.complete": "[Survey complete]",
  "cargo.stray_pickup": "[Stray cargo picked up]",
  "ui.promo_purchase": "[Promotion approved]",
  "vehicle.horn": "[Horn]",
  "progression.review_seal": "[Review sealed]",
  "progression.docket_goal": "[Docket goal done]",
  "progression.docket_done": "[Docket complete]",
  "progression.tenure_up": "[Tenure level up]",
  "progression.commendation": "[Commendation awarded]",
  "progression.core_sample": "[Core sample found]",
  "progression.walkthrough": "[Final Walkthrough]",
  "progression.brief_done": "[Brief task done]",
  "progression.closing_bonus": "[Closing bonus paid]",
  "progression.monument_tier": "[Monument tier built]",
  "convoy.record": "[Convoy route recording]",
  "convoy.depart": "[Convoy departing]",
  "convoy.dock": "[Convoy docked]",
  "puck_toss.throw": "[Puck thrown]",
  "puck_toss.land": "[Puck landed]",
  "puck_toss.finish": "[Puck Toss round scored]",
  "notice.post": "[Notice pinned]",
  "music.radio_tune": "[Radio track changed]",
  "vehicle.hopper_dump": "[Hopper unloading]",
  "robot.delivered": "[Robot delivered cargo]",
  "build.finish": "[Build finished]",
  "build.invalid": "[Cannot build here]",
  "logistics.railshot_launch": "[Railshot launched]",
  // Loops (subtitle-only, shown once when the loop starts)
  "travel.charge_loop": "[Relay pad charging]",
  "travel.recall_loop": "[Outpost recall humming]",
  "vehicle.behemoth_loop": "[Behemoth rumbling]",
  "prod.kiln_loop": "[Kiln roaring]",
  "build.beam_loop": "[Beam building]",
};
