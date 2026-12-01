// Sound caption model (audio-direction section 9): pure helpers, no DOM. A caption is one short transient line for a
// captioned audio cue. The same cue repeating inside the dedupe window refreshes the existing line instead of stacking.

import type { AudioCueId } from "@moon-cleanup/shared";
import { CAPTION_TEXT } from "../../audio/captions";

/** How long one caption stays up. */
export const CAPTION_LIFETIME_MS = 2600;
/** The same cue again inside this window refreshes its line rather than adding another. */
export const CAPTION_DEDUPE_MS = 1200;
/** Most captions visible at once; the oldest drops first. */
export const CAPTION_MAX_VISIBLE = 3;

export interface CaptionLine {
  /** Increments per new line (React key). A refreshed line keeps its seq. */
  readonly seq: number;
  readonly cueId: AudioCueId;
  readonly text: string;
  /** Clock ms when the line expires. */
  readonly expiresAtMs: number;
  /** When the line was last (re)raised, for dedupe. */
  readonly raisedAtMs: number;
}

/** The caption text for a cue, or `null` when the cue is never captioned. */
export function captionTextFor(cueId: AudioCueId): string | null {
  return CAPTION_TEXT[cueId] ?? null;
}

/** Applies one raised cue to the visible list (pure). Returns the same array when the cue is not captioned. */
export function raiseCaption(
  lines: readonly CaptionLine[],
  cueId: AudioCueId,
  nowMs: number,
  nextSeq: number,
): readonly CaptionLine[] {
  const text = captionTextFor(cueId);
  if (text === null) return lines;
  const expiresAtMs = nowMs + CAPTION_LIFETIME_MS;
  const index = lines.findIndex((line) => line.cueId === cueId && nowMs - line.raisedAtMs < CAPTION_DEDUPE_MS);
  if (index >= 0) {
    return lines.map((line, i) => (i === index ? { ...line, expiresAtMs, raisedAtMs: nowMs } : line));
  }
  const next = [...lines, { seq: nextSeq, cueId, text, expiresAtMs, raisedAtMs: nowMs }];
  return next.length > CAPTION_MAX_VISIBLE ? next.slice(next.length - CAPTION_MAX_VISIBLE) : next;
}

/** Drops expired lines (pure). Returns the same array when none expired. */
export function pruneCaptions(lines: readonly CaptionLine[], nowMs: number): readonly CaptionLine[] {
  const kept = lines.filter((line) => line.expiresAtMs > nowMs);
  return kept.length === lines.length ? lines : kept;
}
