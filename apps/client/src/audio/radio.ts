// Brightside FM: the in-world radio. Plays one synthesised track at a time through the music bus (a gentle low-pass makes
// it a suit radio), auto-advances at the end, prefetches the next track near the end, and steps the adaptive music down
// while it is on. Track synthesis runs one beat per `tick`, so no frame pays for a whole track. After a track is
// copied into its AudioBuffer the Float32 scratch is dropped; only the current and one prefetched track are resident.

import { RADIO_TRACKS, type RadioTrackId, type RadioTrackInfo } from "@moon-cleanup/shared";
import { MUSIC_RATE } from "./dsp";
import type { RadioApi, RadioNowPlaying } from "./music-api";
import { RADIO_BEATS, allocTrack, finishTrack, renderTrackBeat, renderTuneBlip, trackSeconds } from "./radio-tracks";
import type { ABuffer, AContext, AGain, ASource } from "./webaudio-types";

const FADE_IN_S = 0.4;
const FADE_OUT_S = 0.25;
const PREFETCH_S = 8;
const MUSIC_DUCK_LEVEL = 0.12;

interface Render {
  readonly id: RadioTrackId;
  readonly pcm: Float32Array;
  beats: number;
}

interface Voice {
  readonly src: ASource;
  readonly gain: AGain;
  readonly startedAt: number;
  endAt: number;
}

/** What the radio needs of the music director (a seam for tests). */
export interface RadioMusicSink {
  setLevel(level: number, tcS?: number): void;
}

export class RadioPlayer implements RadioApi {
  readonly tracks: readonly RadioTrackInfo[] = RADIO_TRACKS;
  private on = false;
  private index = 0;
  private volume = 0.9;
  private readonly out: AGain;
  private readonly buffers = new Map<RadioTrackId, ABuffer>();
  private render: Render | null = null;
  private voice: Voice | null = null;
  private readonly retiring: Voice[] = [];
  private blip: Float32Array | null = null;
  private blipBuffer: ABuffer | null = null;
  private readonly listeners = new Set<() => void>();
  private nowS = 0;
  private disposed = false;

  constructor(
    private readonly ctx: AContext,
    dest: AGain,
    private readonly music: RadioMusicSink,
  ) {
    this.out = ctx.createGain();
    this.out.gain.value = this.volume;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 6500;
    lp.Q.value = 0.6;
    this.out.connect(lp);
    lp.connect(dest);
  }

  get isOn(): boolean {
    return this.on;
  }

  get residentBytes(): number {
    let b = this.render?.pcm.length ?? 0;
    for (const buf of this.buffers.values()) b += buf.length;
    return b * 4;
  }

  setOn(on: boolean): void {
    if (on === this.on || this.disposed) return;
    this.on = on;
    if (on) {
      this.music.setLevel(MUSIC_DUCK_LEVEL, 0.6);
      this.playBlip();
      this.startTrack();
    } else {
      this.music.setLevel(1, 1.2);
      this.stopVoice(FADE_OUT_S);
      this.render = null;
    }
    this.notify();
  }

  toggle(): void {
    this.setOn(!this.on);
  }

  select(id: RadioTrackId): void {
    const i = this.tracks.findIndex((t) => t.id === id);
    if (i < 0) return;
    this.index = i;
    if (!this.on) {
      this.setOn(true);
      return;
    }
    this.change();
  }

  next(): void {
    this.index = (this.index + 1) % this.tracks.length;
    if (this.on) this.change();
    else this.notify();
  }

  prev(): void {
    this.index = (this.index + this.tracks.length - 1) % this.tracks.length;
    if (this.on) this.change();
    else this.notify();
  }

  setVolume(v01: number): void {
    this.volume = Math.max(0, Math.min(1, v01));
    this.out.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
  }

  nowPlaying(): RadioNowPlaying | null {
    if (!this.on) return null;
    const track = this.tracks[this.index];
    if (track === undefined) return null;
    const v = this.voice;
    return {
      track,
      index: this.index,
      loading: v === null,
      durationS: trackSeconds(track.id),
      elapsedS: v === null ? 0 : Math.max(0, this.ctx.currentTime - v.startedAt),
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** A few times per second: renders one beat of a pending track, starts it, advances at the end, retires old voices. */
  tick(nowS: number): void {
    this.nowS = nowS;
    const t = this.ctx.currentTime;
    for (let i = this.retiring.length - 1; i >= 0; i--) {
      const v = this.retiring[i];
      if (v !== undefined && t >= v.endAt) {
        this.teardown(v);
        this.retiring.splice(i, 1);
      }
    }
    if (!this.on) return;
    this.renderStep();
    const cur = this.tracks[this.index];
    if (cur === undefined) return;
    if (this.voice === null) {
      const buf = this.buffers.get(cur.id);
      if (buf !== undefined) this.startVoice(buf);
      else if (this.render === null) this.beginRender(cur.id);
      return;
    }
    const left = this.voice.endAt - t;
    if (left <= 0.05) {
      this.index = (this.index + 1) % this.tracks.length;
      this.change(false);
    } else if (left < PREFETCH_S) {
      const nxt = this.tracks[(this.index + 1) % this.tracks.length];
      if (nxt !== undefined && !this.buffers.has(nxt.id) && this.render === null) this.beginRender(nxt.id);
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.voice !== null) this.teardown(this.voice);
    for (const v of this.retiring) this.teardown(v);
    this.voice = null;
    this.retiring.length = 0;
    this.buffers.clear();
    this.render = null;
    this.listeners.clear();
    this.out.disconnect();
  }

  // ---- internals ----

  private change(blip = true): void {
    this.stopVoice(FADE_OUT_S);
    if (blip) this.playBlip();
    this.startTrack();
    this.notify();
  }

  private startTrack(): void {
    const track = this.tracks[this.index];
    if (track === undefined) return;
    // Evict every buffer except the one we want and the one that plays next (keeps resident memory at about two tracks).
    const keepNext = this.tracks[(this.index + 1) % this.tracks.length]?.id;
    for (const id of [...this.buffers.keys()]) if (id !== track.id && id !== keepNext) this.buffers.delete(id);
    if (this.render !== null && this.render.id !== track.id) this.render = null;
    if (!this.buffers.has(track.id) && this.render === null) this.beginRender(track.id);
  }

  private beginRender(id: RadioTrackId): void {
    this.render = { id, pcm: allocTrack(id), beats: 0 };
  }

  private renderStep(): void {
    const r = this.render;
    if (r === null) return;
    // A beat is a few ms of DSP; two per call keeps a track ready in about a second without a visible hitch.
    for (let i = 0; i < 2 && r.beats < RADIO_BEATS; i++) renderTrackBeat(r.id, r.pcm, r.beats++);
    if (r.beats < RADIO_BEATS) return;
    finishTrack(r.pcm);
    const buf = this.ctx.createBuffer(1, r.pcm.length, MUSIC_RATE);
    buf.copyToChannel(r.pcm, 0);
    this.buffers.set(r.id, buf);
    this.render = null;
  }

  private startVoice(buf: ABuffer): void {
    const t = this.ctx.currentTime + 0.03;
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(1, t + FADE_IN_S);
    gain.connect(this.out);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = false;
    src.connect(gain);
    src.start(t);
    this.voice = { src, gain, startedAt: t, endAt: t + buf.duration };
    this.notify();
  }

  private stopVoice(fadeS: number): void {
    const v = this.voice;
    if (v === null) return;
    this.voice = null;
    const t = this.ctx.currentTime;
    v.gain.gain.cancelScheduledValues(t);
    v.gain.gain.setValueAtTime(v.gain.gain.value, t);
    v.gain.gain.linearRampToValueAtTime(0, t + fadeS);
    v.endAt = t + fadeS + 0.05;
    this.retiring.push(v);
  }

  private playBlip(): void {
    if (this.blipBuffer === null) {
      this.blip ??= renderTuneBlip();
      this.blipBuffer = this.ctx.createBuffer(1, this.blip.length, MUSIC_RATE);
      this.blipBuffer.copyToChannel(this.blip, 0);
      this.blip = null;
    }
    const g = this.ctx.createGain();
    g.gain.value = 0.7;
    g.connect(this.out);
    const src = this.ctx.createBufferSource();
    src.buffer = this.blipBuffer;
    src.connect(g);
    src.start(this.ctx.currentTime + 0.01);
    // Tear down when it ends (a one-shot node pair; the retiring list handles the rest).
    this.retiring.push({
      src,
      gain: g,
      startedAt: this.ctx.currentTime,
      endAt: this.ctx.currentTime + this.blipBuffer.duration + 0.1,
    });
  }

  private teardown(v: Voice): void {
    try {
      v.src.stop();
    } catch {
      // already stopped
    }
    v.src.disconnect();
    v.gain.disconnect();
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  /** Last tick time (diagnostics). */
  get lastTickS(): number {
    return this.nowS;
  }
}
