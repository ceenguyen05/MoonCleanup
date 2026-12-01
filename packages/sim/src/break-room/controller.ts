// Break Room activities (M3-W3-T04; contract sim/break-room, events/gameplay-meta `puck_toss.*` / `notice.*`).
//
// Puck Toss: a round of tosses with the house puck at lanes of set lengths. Each toss flies analytically with the same
// launch model as a carried-puck throw (tool-feel speeds / pitch / release height, lunar gravity): no physics engine, no
// randomness, integer charge / aim inputs, so every host scores the same inputs identically. Landing resolves after the
// real flight time (low-G hang time), then scores by ring. Cosmetic only: medal + per-Contract board, never Lumens.
//
// Notice Board: preset phrases (any member) or sanitised free text (data `freeTextMinRole` and up), per-member cooldown,
// per-author cap, oldest evicted when full. Removal: the author (player id hash) or data `moderateMinRole` and up.
//
// Hash-neutral and observational: nothing here feeds the room state hash. Board and notices ride additive META data keys
// (`br:`). Hot path: `step` returns at once while no round is active; an active round costs one reach check per member.
import type {
  BreakRoomIntent,
  BreakRoomRejectReason,
  BreakRoomResult,
  ContractRole,
  NoticePhraseId,
  NoticeRemoveReason,
  NoticeRow,
  PuckTossBoardRow,
  PuckTossCancelReason,
  PuckTossMedal,
  PuckTossRoundView,
  SimEventMap,
  SimEventName,
} from "@moon-cleanup/shared";
import {
  CONTRACT_ROLE_RANK,
  MAX_PLAYERS_PER_ROOM,
  NOTICE_BOARD_MAX,
  NOTICE_PHRASE_IDS,
  PUCK_TOSS_AIM_MAX,
  PUCK_TOSS_BOARD_MAX,
  PUCK_TOSS_CHARGE_MAX,
  sanitizeNoticeText,
} from "@moon-cleanup/shared";
import type { BreakRoomRulesTable } from "@moon-cleanup/game-data";
import { cosTurn, sinTurn } from "../math/trig";

/**
 * META data-key prefix of the Break Room (`br:p.` board, `br:n.` preset notice, `br:t.` short free-text notice,
 * `br:u.` chunk of a longer free-text notice, `br:a.` author name of a notice).
 */
export const BREAK_ROOM_META_KEY_PREFIX = "br:";
const KEY_MAX_BYTES = 64;
const MEDAL_LETTER: Record<PuckTossMedal, string> = { gold: "g", silver: "s", bronze: "b", none: "n" };
const NO_TICK = -0x7fff_ffff;
/** Most chunk keys one long free-text notice may take (longer ones stay session-only). */
const NOTICE_CHUNKS_MAX = 12;
/** Most `br:u.` chunk keys per capture (META holds <= 192 keys in all; the rest is session-only, newest notices first). */
const NOTICE_CHUNK_KEYS_BUDGET = 24;

/** Launch numbers of a toss (the carried-puck throw of tool-feel.json, base values without member multipliers). */
export interface PuckTossLaunch {
  readonly throwMinMps: number;
  readonly throwMaxMps: number;
  readonly throwCos: number;
  readonly throwSin: number;
  readonly throwHeightM: number;
  readonly gravityMps2: number;
}

/** What the Break Room needs from the room. */
export interface BreakRoomHost {
  readonly tickHz: number;
  emit<K extends SimEventName>(name: K, payload: SimEventMap[K]): void;
  isPresent(slot: number): boolean;
  /** Vehicle the slot rides (>= 0) or -1. */
  ridingOf(slot: number): number;
  /** True when the slot's avatar stands within `reachFromOutpostM` of an outpost pad centre. */
  nearOutpost(slot: number, reachM: number): boolean;
  roleOf(slot: number): ContractRole;
  displayName(slot: number): string;
  playerId(slot: number): string;
  /** True while the room may not run Break Room activities (ending timeline, Renewal countdown). */
  blocked(): boolean;
}

interface BoardEntry {
  authorHash: number;
  displayName: string;
  score: number;
  bulls: number;
  medal: PuckTossMedal;
  tick: number;
}

interface Notice {
  id: number;
  /** Index into NOTICE_PHRASE_IDS, or -1 for free text. */
  phrase: number;
  text: string | null;
  authorHash: number;
  authorName: string;
  postedTick: number;
}

/** FNV-1a 32-bit of a string (author identity across rejoins without keeping the raw id in META). */
function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function medalOfLetter(l: string | undefined): PuckTossMedal | null {
  return l === "g" ? "gold" : l === "s" ? "silver" : l === "b" ? "bronze" : l === "n" ? "none" : null;
}

function encodeKeyText(s: string): string {
  return encodeURIComponent(s);
}
function decodeKeyText(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

/** Splits percent-encoded text into pieces of at most `max` chars without cutting a `%XX` escape. */
function splitEncoded(enc: string, max: number): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < enc.length) {
    let end = Math.min(enc.length, i + max);
    // Back up when the cut would land inside an escape (%X | X or % | XX).
    if (end < enc.length) {
      if (enc[end - 1] === "%") end -= 1;
      else if (end - 2 >= i && enc[end - 2] === "%") end -= 2;
    }
    if (end <= i) return [];
    out.push(enc.slice(i, end));
    i = end;
  }
  return out;
}

/** Longest prefix (whole code points) of `name` whose percent-encoding fits `maxChars`. */
function fitEncodedName(name: string, maxChars: number): string {
  let out = "";
  let enc = 0;
  for (const ch of name) {
    const e = encodeKeyText(ch).length;
    if (enc + e > maxChars) break;
    out += ch;
    enc += e;
  }
  return out;
}

function boardOrder(a: BoardEntry, b: BoardEntry): number {
  return b.score - a.score || b.bulls - a.bulls || a.tick - b.tick || a.authorHash - b.authorHash;
}

export class BreakRoomController {
  private readonly rules: BreakRoomRulesTable;
  private readonly launch: PuckTossLaunch;
  private readonly tickHz: number;
  private readonly cooldownTicks: number;
  private readonly timeoutTicks: number;
  private readonly postCooldownTicks: number;
  private readonly freeTextRank: number;
  private readonly moderateRank: number;

  // Per-slot Puck Toss round (typed arrays, no per-tick allocation).
  private readonly active = new Uint8Array(MAX_PLAYERS_PER_ROOM);
  private readonly tossIndex = new Int32Array(MAX_PLAYERS_PER_ROOM);
  private readonly score = new Int32Array(MAX_PLAYERS_PER_ROOM);
  private readonly bulls = new Int32Array(MAX_PLAYERS_PER_ROOM);
  private readonly lastActionTick = new Int32Array(MAX_PLAYERS_PER_ROOM);
  private readonly nextTossTick = new Int32Array(MAX_PLAYERS_PER_ROOM);
  private readonly landTick = new Int32Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  private readonly landAlong = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly landAcross = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly lastPostTick = new Int32Array(MAX_PLAYERS_PER_ROOM).fill(NO_TICK);
  private activeCount = 0;

  private board: BoardEntry[] = [];
  private notices: Notice[] = [];
  private nextNoticeId = 1;

  constructor(rules: BreakRoomRulesTable, launch: PuckTossLaunch, tickHz: number) {
    this.rules = rules;
    this.launch = launch;
    this.tickHz = tickHz;
    this.cooldownTicks = Math.max(0, Math.round(rules.puckToss.tossCooldownS * tickHz));
    this.timeoutTicks = Math.max(1, Math.round(rules.puckToss.roundTimeoutS * tickHz));
    this.postCooldownTicks = Math.max(0, Math.round(rules.noticeBoard.postCooldownS * tickHz));
    this.freeTextRank = CONTRACT_ROLE_RANK[rules.noticeBoard.freeTextMinRole];
    this.moderateRank = CONTRACT_ROLE_RANK[rules.noticeBoard.moderateMinRole];
  }

  get anyActive(): boolean {
    return this.activeCount > 0;
  }

  // ---- Intents ----------------------------------------------------------------------------------------------------

  apply(slot: number, intent: BreakRoomIntent, tick: number, host: BreakRoomHost): BreakRoomResult {
    const requestId = intent.requestId;
    const code = this.applyCode(slot, intent, tick, host);
    return code === null ? { requestId, ok: true } : { requestId, ok: false, code };
  }

  private applyCode(
    slot: number,
    intent: BreakRoomIntent,
    tick: number,
    host: BreakRoomHost,
  ): BreakRoomRejectReason | null {
    if (!(slot >= 0 && slot < MAX_PLAYERS_PER_ROOM) || !host.isPresent(slot)) return "not_present";
    switch (intent.kind) {
      case "puck_toss_start":
        return this.start(slot, tick, host);
      case "puck_toss_throw":
        return this.toss(slot, intent.charge, intent.aim, tick, host);
      case "puck_toss_cancel":
        if (this.active[slot] === 0) return "no_round";
        this.end(slot, tick, "requested", host);
        return null;
      case "notice_post":
        return this.post(slot, intent.phraseId, intent.text, tick, host);
      case "notice_remove":
        return this.remove(slot, intent.messageId, tick, host);
      default:
        return "bad_input";
    }
  }

  private start(slot: number, tick: number, host: BreakRoomHost): BreakRoomRejectReason | null {
    if (host.blocked()) return "blocked";
    if (this.active[slot] !== 0) return "round_active";
    if (host.ridingOf(slot) >= 0) return "in_vehicle";
    if (!host.nearOutpost(slot, this.rules.reachFromOutpostM)) return "not_in_break_room";
    const P = this.rules.puckToss;
    this.active[slot] = 1;
    this.activeCount++;
    this.tossIndex[slot] = 0;
    this.score[slot] = 0;
    this.bulls[slot] = 0;
    this.lastActionTick[slot] = tick;
    this.nextTossTick[slot] = tick;
    this.landTick[slot] = -1;
    host.emit("puck_toss.started", {
      tick,
      actorSlot: slot,
      tossesPerRound: P.tossesPerRound,
      lanesM: P.lanesM.slice(),
    });
    return null;
  }

  private toss(
    slot: number,
    charge: number,
    aim: number,
    tick: number,
    host: BreakRoomHost,
  ): BreakRoomRejectReason | null {
    if (this.active[slot] === 0) return "no_round";
    if (this.landTick[slot]! >= 0) return "in_flight";
    if (tick < this.nextTossTick[slot]!) return "cooldown";
    if (!Number.isInteger(charge) || charge < 0 || charge > PUCK_TOSS_CHARGE_MAX) return "bad_input";
    if (!Number.isInteger(aim) || aim < -PUCK_TOSS_AIM_MAX || aim > PUCK_TOSS_AIM_MAX) return "bad_input";
    if (host.ridingOf(slot) >= 0) return "in_vehicle";
    const L = this.launch;
    const speed = L.throwMinMps + ((L.throwMaxMps - L.throwMinMps) * charge) / PUCK_TOSS_CHARGE_MAX;
    const vh = speed * L.throwCos;
    const vv = speed * L.throwSin;
    const g = L.gravityMps2;
    const flightS = (vv + Math.sqrt(vv * vv + 2 * g * L.throwHeightM)) / g;
    const dist = vh * flightS;
    const aimDeg = (aim * this.rules.puckToss.maxAimDeg) / PUCK_TOSS_AIM_MAX;
    const turn = aimDeg / 360;
    this.landAlong[slot] = dist * cosTurn(turn);
    this.landAcross[slot] = dist * sinTurn(turn);
    const land = tick + Math.max(1, Math.ceil(flightS * this.tickHz));
    this.landTick[slot] = land;
    this.lastActionTick[slot] = tick;
    host.emit("puck_toss.thrown", {
      tick,
      actorSlot: slot,
      tossIndex: this.tossIndex[slot]!,
      speedMps: Math.round(speed * 1000) / 1000,
      aimDeg: Math.round(aimDeg * 1000) / 1000,
      landTick: land,
    });
    return null;
  }

  private post(
    slot: number,
    phraseId: NoticePhraseId | undefined,
    text: string | undefined,
    tick: number,
    host: BreakRoomHost,
  ): BreakRoomRejectReason | null {
    const N = this.rules.noticeBoard;
    if ((phraseId === undefined) === (text === undefined)) return "bad_input";
    if (!host.nearOutpost(slot, this.rules.reachFromOutpostM)) return "not_in_break_room";
    if (tick < this.lastPostTick[slot]! + this.postCooldownTicks) return "rate_limited";
    let phrase = -1;
    let clean: string | null = null;
    if (phraseId !== undefined) {
      phrase = (NOTICE_PHRASE_IDS as readonly string[]).indexOf(phraseId);
      if (phrase < 0) return "bad_input";
    } else {
      if (CONTRACT_ROLE_RANK[host.roleOf(slot)] < this.freeTextRank) return "role_blocked";
      clean = sanitizeNoticeText(text!);
      if (clean.length === 0) return "empty";
    }
    const author = hash32(host.playerId(slot));
    let mine = 0;
    for (const n of this.notices) if (n.authorHash === author) mine++;
    if (mine >= N.maxPerAuthor) return "author_cap";
    const cap = Math.min(N.maxNotices, NOTICE_BOARD_MAX);
    while (this.notices.length >= cap) {
      const old = this.notices.shift()!;
      host.emit("notice.removed", { tick, actorSlot: null, messageId: old.id, reason: "evicted" });
    }
    const id = this.nextNoticeId;
    this.nextNoticeId = id >= 0xffff_fffe ? 1 : id + 1;
    const authorName = host.displayName(slot);
    this.notices.push({ id, phrase, text: clean, authorHash: author, authorName, postedTick: tick });
    this.lastPostTick[slot] = tick;
    host.emit("notice.posted", {
      tick,
      actorSlot: slot,
      messageId: id,
      phraseId: phrase >= 0 ? NOTICE_PHRASE_IDS[phrase]! : null,
      text: clean,
      authorName,
    });
    return null;
  }

  private remove(slot: number, messageId: number, tick: number, host: BreakRoomHost): BreakRoomRejectReason | null {
    if (!Number.isInteger(messageId)) return "bad_input";
    const i = this.notices.findIndex((n) => n.id === messageId);
    if (i < 0) return "not_found";
    const own = this.notices[i]!.authorHash === hash32(host.playerId(slot));
    if (!own && CONTRACT_ROLE_RANK[host.roleOf(slot)] < this.moderateRank) return "not_allowed";
    this.notices.splice(i, 1);
    const reason: NoticeRemoveReason = own ? "removed" : "moderated";
    host.emit("notice.removed", { tick, actorSlot: slot, messageId, reason });
    return null;
  }

  // ---- Tick -------------------------------------------------------------------------------------------------------

  step(tick: number, host: BreakRoomHost): void {
    if (this.activeCount === 0) return;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      if (this.active[s] === 0) continue;
      if (!host.isPresent(s)) {
        this.end(s, tick, "disconnected", host);
        continue;
      }
      if (this.landTick[s]! >= 0) {
        if (tick >= this.landTick[s]!) this.land(s, tick, host);
        continue;
      }
      if (host.blocked()) this.end(s, tick, "ending", host);
      else if (tick - this.lastActionTick[s]! > this.timeoutTicks) this.end(s, tick, "timeout", host);
      else if (!host.nearOutpost(s, this.rules.reachFromOutpostM)) this.end(s, tick, "left_break_room", host);
    }
  }

  private land(slot: number, tick: number, host: BreakRoomHost): void {
    const P = this.rules.puckToss;
    const k = this.tossIndex[slot]!;
    const lane = P.lanesM[k] ?? P.lanesM[P.lanesM.length - 1]!;
    const along = this.landAlong[slot]!;
    const across = this.landAcross[slot]!;
    const dx = along - lane;
    const miss = Math.round(Math.sqrt(dx * dx + across * across) * 100) / 100;
    let ring = -1;
    for (let r = 0; r < P.ringRadiiM.length; r++) {
      if (miss <= P.ringRadiiM[r]!) {
        ring = r;
        break;
      }
    }
    const points = ring >= 0 ? P.ringPoints[ring]! : 0;
    this.score[slot] = this.score[slot]! + points;
    if (ring === 0) this.bulls[slot] = this.bulls[slot]! + 1;
    this.landTick[slot] = -1;
    this.lastActionTick[slot] = tick;
    this.nextTossTick[slot] = tick + this.cooldownTicks;
    this.tossIndex[slot] = k + 1;
    host.emit("puck_toss.landed", {
      tick,
      actorSlot: slot,
      tossIndex: k,
      alongM: Math.round(along * 100) / 100,
      acrossM: Math.round(across * 100) / 100,
      missM: miss,
      ring,
      points,
      roundScore: this.score[slot]!,
    });
    if (k + 1 >= P.tossesPerRound) this.finish(slot, tick, host);
  }

  private finish(slot: number, tick: number, host: BreakRoomHost): void {
    const M = this.rules.puckToss.medalScores;
    const score = this.score[slot]!;
    const bulls = this.bulls[slot]!;
    const medal: PuckTossMedal =
      score >= M.gold ? "gold" : score >= M.silver ? "silver" : score >= M.bronze ? "bronze" : "none";
    this.active[slot] = 0;
    this.activeCount--;
    const prevTop = this.board[0]?.score ?? -1;
    const entry: BoardEntry = {
      authorHash: hash32(host.playerId(slot)),
      displayName: host.displayName(slot).slice(0, 32),
      score,
      bulls,
      medal,
      tick,
    };
    let personalBest = false;
    if (score > 0) {
      const i = this.board.findIndex((b) => b.authorHash === entry.authorHash);
      if (i < 0 || boardOrder(entry, this.board[i]!) < 0) {
        personalBest = true;
        if (i >= 0) this.board.splice(i, 1);
        this.board.push(entry);
        this.board.sort(boardOrder);
        const cap = Math.min(this.rules.puckToss.boardSize, PUCK_TOSS_BOARD_MAX);
        if (this.board.length > cap) this.board.length = cap;
      }
    }
    const rankIdx = this.board.findIndex((b) => b.authorHash === entry.authorHash);
    host.emit("puck_toss.finished", {
      tick,
      actorSlot: slot,
      score,
      bulls,
      medal,
      boardRank: rankIdx >= 0 ? rankIdx + 1 : -1,
      roomRecord: personalBest && score > prevTop,
      personalBest,
    });
  }

  private end(slot: number, tick: number, reason: PuckTossCancelReason, host: BreakRoomHost): void {
    if (this.active[slot] === 0) return;
    this.active[slot] = 0;
    this.activeCount--;
    this.landTick[slot] = -1;
    host.emit("puck_toss.cancelled", { tick, actorSlot: slot, reason });
  }

  /** A member left: their round ends (no event when they are gone) and their post cooldown resets. */
  removeSlot(slot: number, tick: number, host: BreakRoomHost): void {
    this.end(slot, tick, "disconnected", host);
    this.lastPostTick[slot] = NO_TICK;
  }

  /** Ends every round (ending timeline / Renewal). */
  cancelAll(tick: number, host: BreakRoomHost): void {
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) this.end(s, tick, "ending", host);
  }

  // ---- Read-outs --------------------------------------------------------------------------------------------------

  roundView(slot: number): PuckTossRoundView | null {
    if (this.active[slot] !== 1) return null;
    const P = this.rules.puckToss;
    const k = this.tossIndex[slot]!;
    return {
      tossIndex: k,
      tossesPerRound: P.tossesPerRound,
      score: this.score[slot]!,
      bulls: this.bulls[slot]!,
      laneM: P.lanesM[Math.min(k, P.lanesM.length - 1)]!,
      inFlight: this.landTick[slot]! >= 0,
    };
  }

  boardRows(): PuckTossBoardRow[] {
    return this.board.map((b, i) => ({
      rank: i + 1,
      score: b.score,
      bulls: b.bulls,
      medal: b.medal,
      displayName: b.displayName,
    }));
  }

  noticeRows(host: BreakRoomHost): NoticeRow[] {
    const out: NoticeRow[] = [];
    for (const n of this.notices) {
      let authorSlot = -1;
      for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
        if (host.isPresent(s) && hash32(host.playerId(s)) === n.authorHash) {
          authorSlot = s;
          break;
        }
      }
      out.push({
        messageId: n.id,
        phraseId: n.phrase >= 0 ? NOTICE_PHRASE_IDS[n.phrase]! : null,
        text: n.text,
        authorName: n.authorName,
        authorSlot,
        postedTick: n.postedTick,
      });
    }
    return out;
  }

  // ---- META keys --------------------------------------------------------------------------------------------------

  captureKeys(): Record<string, number> {
    const out: Record<string, number> = {};
    const P = BREAK_ROOM_META_KEY_PREFIX;
    for (const b of this.board) {
      const base = `${P}p.${b.score.toString(36)}.${b.bulls.toString(36)}.${MEDAL_LETTER[b.medal]}.${b.authorHash.toString(36)}.${Math.max(0, b.tick).toString(36)}`;
      const named = `${base}.${encodeKeyText(b.displayName)}`;
      const key = named.length <= KEY_MAX_BYTES ? named : base;
      if (key.length <= KEY_MAX_BYTES) out[key] = 1;
    }
    let chunkBudget = NOTICE_CHUNK_KEYS_BUDGET;
    // Newest notices first, so the budget favours them.
    for (let ni = this.notices.length - 1; ni >= 0; ni--) {
      const n = this.notices[ni]!;
      const head = `${n.id.toString(36)}.${n.authorHash.toString(36)}.${Math.max(0, n.postedTick).toString(36)}`;
      let saved = false;
      if (n.phrase >= 0) {
        const key = `${P}n.${head}.${n.phrase.toString(36)}`;
        if (key.length <= KEY_MAX_BYTES) {
          out[key] = 1;
          saved = true;
        }
      } else {
        const enc = encodeKeyText(n.text ?? "");
        const single = `${P}t.${head}.${enc}`;
        if (single.length <= KEY_MAX_BYTES) {
          out[single] = 1;
          saved = true;
        } else {
          // Longer free text: chunked keys `br:u.<head>.<index>.<count>.<piece>` (reassembled on restore).
          const room = KEY_MAX_BYTES - `${P}u.${head}.`.length - 4;
          const pieces = room >= 8 ? splitEncoded(enc, room) : [];
          if (pieces.length > 0 && pieces.length <= NOTICE_CHUNKS_MAX && pieces.length <= chunkBudget) {
            const count = pieces.length.toString(36);
            for (let c = 0; c < pieces.length; c++) out[`${P}u.${head}.${c.toString(36)}.${count}.${pieces[c]}`] = 1;
            chunkBudget -= pieces.length;
            saved = true;
          }
        }
      }
      // Author name (cosmetic): one extra key when there is room for at least a few characters.
      if (saved && n.authorName.length > 0) {
        const prefix = `${P}a.${n.id.toString(36)}.`;
        const name = fitEncodedName(n.authorName.slice(0, 32), KEY_MAX_BYTES - prefix.length);
        if (name.length > 0) out[`${prefix}${encodeKeyText(name)}`] = 1;
      }
    }
    return out;
  }

  /** Restores board and notices from `br:` keys and removes them from `gear`; active rounds are dropped. */
  restoreKeys(gear: Record<string, number>): void {
    this.board = [];
    this.notices = [];
    this.nextNoticeId = 1;
    this.active.fill(0);
    this.activeCount = 0;
    this.landTick.fill(-1);
    this.lastPostTick.fill(NO_TICK);
    const P = BREAK_ROOM_META_KEY_PREFIX;
    const chunked = new Map<
      string,
      { id: number; authorHash: number; postedTick: number; count: number; pieces: (string | undefined)[] }
    >();
    const names = new Map<number, string>();
    for (const raw of Object.keys(gear)) {
      if (!raw.startsWith(P)) continue;
      delete gear[raw];
      const parts = raw.slice(P.length).split(".");
      const kind = parts[0];
      if (kind === "p") {
        const score = parseInt(parts[1] ?? "", 36);
        const bulls = parseInt(parts[2] ?? "", 36);
        const medal = medalOfLetter(parts[3]);
        const authorHash = parseInt(parts[4] ?? "", 36);
        const tick = parseInt(parts[5] ?? "", 36);
        if (!(Number.isInteger(score) && score > 0 && score <= 100_000)) continue;
        if (!(Number.isInteger(bulls) && bulls >= 0 && bulls <= 100) || medal === null) continue;
        if (!(Number.isInteger(authorHash) && authorHash >= 0 && authorHash <= 0xffff_ffff) || !Number.isInteger(tick))
          continue;
        const name = parts.length > 6 ? decodeKeyText(parts.slice(6).join(".")) : "";
        if (this.board.some((b) => b.authorHash === authorHash)) continue;
        this.board.push({ authorHash, displayName: (name ?? "").slice(0, 32), score, bulls, medal, tick });
      } else if (kind === "n" || kind === "t") {
        const id = parseInt(parts[1] ?? "", 36);
        const authorHash = parseInt(parts[2] ?? "", 36);
        const postedTick = parseInt(parts[3] ?? "", 36);
        if (!(Number.isInteger(id) && id >= 1 && id <= 0xffff_fffe)) continue;
        if (
          !(Number.isInteger(authorHash) && authorHash >= 0 && authorHash <= 0xffff_ffff) ||
          !Number.isInteger(postedTick)
        )
          continue;
        if (this.notices.some((n) => n.id === id)) continue;
        let phrase = -1;
        let text: string | null = null;
        if (kind === "n") {
          phrase = parseInt(parts[4] ?? "", 36);
          if (!(Number.isInteger(phrase) && phrase >= 0 && phrase < NOTICE_PHRASE_IDS.length)) continue;
        } else {
          const decoded = decodeKeyText(parts.slice(4).join("."));
          text = decoded === null ? "" : sanitizeNoticeText(decoded);
          if (text.length === 0) continue;
        }
        this.notices.push({ id, phrase, text, authorHash, authorName: "", postedTick });
        if (id >= this.nextNoticeId) this.nextNoticeId = id + 1;
      } else if (kind === "u") {
        const id = parseInt(parts[1] ?? "", 36);
        const authorHash = parseInt(parts[2] ?? "", 36);
        const postedTick = parseInt(parts[3] ?? "", 36);
        const index = parseInt(parts[4] ?? "", 36);
        const count = parseInt(parts[5] ?? "", 36);
        if (!(Number.isInteger(id) && id >= 1 && id <= 0xffff_fffe)) continue;
        if (
          !(Number.isInteger(authorHash) && authorHash >= 0 && authorHash <= 0xffff_ffff) ||
          !Number.isInteger(postedTick)
        )
          continue;
        if (!(Number.isInteger(count) && count >= 2 && count <= NOTICE_CHUNKS_MAX)) continue;
        if (!(Number.isInteger(index) && index >= 0 && index < count)) continue;
        const gid = `${id}.${authorHash}.${postedTick}.${count}`;
        let g = chunked.get(gid);
        if (g === undefined)
          chunked.set(
            gid,
            (g = { id, authorHash, postedTick, count, pieces: new Array<string | undefined>(count).fill(undefined) }),
          );
        g.pieces[index] = parts.slice(6).join(".");
      } else if (kind === "a") {
        const id = parseInt(parts[1] ?? "", 36);
        if (!(Number.isInteger(id) && id >= 1 && id <= 0xffff_fffe)) continue;
        const decoded = decodeKeyText(parts.slice(2).join("."));
        if (decoded !== null) names.set(id, decoded.replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, "").slice(0, 32));
      }
    }
    for (const g of chunked.values()) {
      if (g.pieces.some((p) => p === undefined) || this.notices.some((n) => n.id === g.id)) continue;
      const decoded = decodeKeyText(g.pieces.join(""));
      const text = decoded === null ? "" : sanitizeNoticeText(decoded);
      if (text.length === 0) continue;
      this.notices.push({
        id: g.id,
        phrase: -1,
        text,
        authorHash: g.authorHash,
        authorName: "",
        postedTick: g.postedTick,
      });
      if (g.id >= this.nextNoticeId) this.nextNoticeId = g.id + 1;
    }
    for (const n of this.notices) n.authorName = names.get(n.id) ?? "";
    this.board.sort(boardOrder);
    const bcap = Math.min(this.rules.puckToss.boardSize, PUCK_TOSS_BOARD_MAX);
    if (this.board.length > bcap) this.board.length = bcap;
    this.notices.sort((a, b) => a.postedTick - b.postedTick || a.id - b.id);
    const ncap = Math.min(this.rules.noticeBoard.maxNotices, NOTICE_BOARD_MAX);
    if (this.notices.length > ncap) this.notices.splice(0, this.notices.length - ncap);
  }
}
