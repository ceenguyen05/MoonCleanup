// Player-facing strings of the title screen. One module so the localization pass lifts them in one go.

export const TITLE_STRINGS = {
  region: "Title screen",
  tagline: "The Moon is dusty. You have a broom.",
  menuLabel: "Main menu",
  play: "Play",
  playHint: "Solo or online co-op",
  howTo: "How to Play",
  howToHint: "Controls, plots and the job",
  settings: "Settings",
  settingsHint: "Key binds, graphics, audio, accessibility",
  credits: "Credits",
  creditsHint: "Who made this",
  back: "Back",
  fullscreen: "Fullscreen",
  exitFullscreen: "Exit fullscreen",
  version: "Version {version}",
  tipLabel: "DOT tip",
  modeTitle: "Choose how to play",
  solo: {
    title: "Solo",
    tag: "Offline",
    body: "Your own Contract on this device. Saves as you play; no server and no account needed.",
    continue: "Continue shift",
    start: "Start a new shift",
    newGame: "New game",
  },
  online: {
    title: "Online",
    tag: "Co-op, up to 6",
    body: "Start a Private Shift and share the invite code, or join a friend's shift by code.",
    go: "Play online",
    inviteReady: "Invite code {code} is ready to join",
  },
  newGame: {
    title: "Start a new game?",
    body: "A fresh Contract starts from zero. Your current shift is no longer loaded on this device.",
    confirm: "Start new game",
    cancel: "Keep my shift",
  },
  creditsBody: {
    heading: "Clean The Moon!",
    lines: ["Design, code and art direction: Casey Nguyen", "Built with three.js, React and Colyseus."],
    rights: "Copyright © 2026 Casey Nguyen. All rights reserved.",
  },
  leaving: "Saving your shift...",
  quitToTitle: "Quit to title",
  quitToTitleHint: "Saves your shift and returns to the title screen",
  quitToTitleOnline: "Leaves the online shift and returns to the title screen",
  tips: [
    "Polished plots pay. Grimy plots judge you silently.",
    "Press H at any time for the Handbook. DOT wrote most of it and is proud of the rest.",
    "Every key can be rebound in Settings > Controls. DOT recommends at least one key for sweeping.",
    "Sell what you sweep at the Assay Counter. Dust in your pocket is just dust.",
    "Upgrades live in the CleanUp Crew HQ. The counters are open around the clock. There is no clock.",
    "Low on frame rate? Settings has graphics presets. The Moon will not mind.",
    "Online shifts hold up to six custodians. Brooms are not shared.",
  ],
} as const;

/** Player-facing game version on the title footer (the deploy's build id stays separate: `VITE_BUILD_VERSION`). */
export const GAME_VERSION = "1.2.2";

/** Seconds between tips on the title screen. */
export const TITLE_TIP_INTERVAL_S = 9;
