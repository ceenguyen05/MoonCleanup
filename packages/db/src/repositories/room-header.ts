// Interim room header blob (M1-W5-T01, codec "room-v3"): the bake hash and the small shared room state (wallet, collected
// Near Parcels, the sim's META save section) that a room restores besides its dust chunks. The full MCSV header envelope
// (structures, robots, players; data-model 3.7) replaces it; until then this keeps the wallet and everything bought
// (Standard Issue tools, suit gear, Promotions Board levels, Roosts) across a room restart in a few hundred bytes.
//
// Layout (little endian):
//   byte 0       flags: bit0 = bake hash present, bit1 = wallet present, bit2 = Near Parcel mask present (v2+),
//                bit3 = sim META section present (v3 only; requires bit1 and bit2)
//   32 bytes     bake hash (only when bit0)
//   8 bytes      wallet lumens, float64 (only when bit1)
//   1 byte       Near Parcel mask, bit k = parcel k collected (only when bit2)
//   u16 version, u16 length, `length` bytes: the sim META section (`MoonRoomSim.captureCheckpoint().meta`; only bit3).
//                The db layer stores it opaquely; the server validates it through `MoonRoomSim.restoreCheckpoint`.
//                bit5 (additive, with bit3): the META length is a u32, for a section over 65535 bytes.
//   u16 version, u16 length, `length` bytes: the server extras section (social + meta-ending state; bit4, additive:
//                headers written before it simply lack the bit and still decode; requires bit1 and bit2; follows the META
//                section when both are present). Opaque to the db layer, same as META. NOTE: a build older than bit4
//                refuses such a header as corrupt (unknown flag), so a rollback past it needs the bump task's codec label.
// "room-v2" (read only): the same layout without bit3.
// "room-v1" (read only): the same layout without bit2/bit3. Its wallet has no parcel mask beside it: the server skips
//   that wallet (review B1, a wallet without the mask lets leave/rejoin re-pay the parcels), see shift-persistence.ts.
// "room-v0" (read only): empty blob, or exactly the 32-byte bake hash.

import {
  BAKE_HASH_HEX_RE,
  ROOM_SIM_EXTRAS_MAX_BYTES,
  ROOM_SIM_META_MAX_BYTES,
  ROOM_WALLET_MAX_LM,
  type RoomHeaderState,
  type RoomSimExtras,
  type RoomSimMeta,
} from "./room-types.ts";

const FLAG_BAKE = 1;
const FLAG_WALLET = 2;
const FLAG_PARCELS = 4;
const FLAG_SIM_META = 8;
const FLAG_SIM_EXTRAS = 16;
const FLAG_SIM_META_WIDE = 32;

/** Largest "room-v2" header: flags + bake hash + wallet + parcel mask. */
export const ROOM_HEADER_V2_MAX_BYTES = 1 + 32 + 8 + 1;

/** Largest "room-v3" header: the v2 fields plus the sim META section (u16 version, u32 length, bytes). */
export const ROOM_HEADER_V3_MAX_BYTES = ROOM_HEADER_V2_MAX_BYTES + 6 + ROOM_SIM_META_MAX_BYTES;

/** Largest header with the extras section as well (bit4). `ROOM_HEADER_V3_MAX_BYTES` stays the META-only bound. */
export const ROOM_HEADER_V3_EXT_MAX_BYTES = ROOM_HEADER_V3_MAX_BYTES + 4 + ROOM_SIM_EXTRAS_MAX_BYTES;

export interface DecodedRoomHeader {
  readonly bakeHash: string | null;
  readonly state: RoomHeaderState | null;
}

function validMeta(meta: RoomSimMeta): boolean {
  return (
    Number.isInteger(meta.version) &&
    meta.version >= 1 &&
    meta.version <= 0xffff &&
    meta.bytes instanceof Uint8Array &&
    meta.bytes.byteLength >= 1 &&
    meta.bytes.byteLength <= ROOM_SIM_META_MAX_BYTES
  );
}

function validExtras(extras: RoomSimExtras): boolean {
  return (
    Number.isInteger(extras.version) &&
    extras.version >= 1 &&
    extras.version <= 0xffff &&
    extras.bytes instanceof Uint8Array &&
    extras.bytes.byteLength >= 1 &&
    extras.bytes.byteLength <= ROOM_SIM_EXTRAS_MAX_BYTES
  );
}

function validState(state: RoomHeaderState): boolean {
  if (!Number.isFinite(state.walletLm) || state.walletLm < 0 || state.walletLm > ROOM_WALLET_MAX_LM) return false;
  const m = state.nearParcelsMask;
  if (!(m === undefined || (Number.isInteger(m) && m >= 0 && m <= 0xff))) return false;
  // The META and extras sections only travel with the wallet and the mask.
  if (state.simMeta !== undefined && !(m !== undefined && validMeta(state.simMeta))) return false;
  if (state.simExtras !== undefined && !(m !== undefined && validExtras(state.simExtras))) return false;
  return true;
}

function encodeHeader(
  bakeHash: string | undefined,
  state: RoomHeaderState | undefined,
  allowMeta: boolean,
): Uint8Array {
  if (bakeHash !== undefined && !BAKE_HASH_HEX_RE.test(bakeHash)) {
    throw new RangeError("bakeHash must be 64 lower-case hex characters");
  }
  if (state !== undefined && !validState(state)) {
    throw new RangeError(
      "walletLm must be finite in [0, MAX_SAFE_INTEGER]; nearParcelsMask an integer in [0, 255]; simMeta needs the " +
        `mask, a version in [1, 65535] and 1..${ROOM_SIM_META_MAX_BYTES} bytes; simExtras needs the mask, a version ` +
        `in [1, 65535] and 1..${ROOM_SIM_EXTRAS_MAX_BYTES} bytes`,
    );
  }
  const meta = state?.simMeta;
  const extras = state?.simExtras;
  if (meta !== undefined && !allowMeta) throw new RangeError("a room-v2 header cannot carry simMeta");
  if (extras !== undefined && !allowMeta) throw new RangeError("a room-v2 header cannot carry simExtras");
  const hasMask = state?.nearParcelsMask !== undefined;
  const metaWide = meta !== undefined && meta.bytes.byteLength > 0xffff;
  const metaHead = metaWide ? 6 : 4;
  const out = new Uint8Array(
    1 +
      (bakeHash === undefined ? 0 : 32) +
      (state === undefined ? 0 : 8) +
      (hasMask ? 1 : 0) +
      (meta === undefined ? 0 : metaHead + meta.bytes.byteLength) +
      (extras === undefined ? 0 : 4 + extras.bytes.byteLength),
  );
  const view = new DataView(out.buffer);
  let at = 1;
  let flags = 0;
  if (bakeHash !== undefined) {
    flags |= FLAG_BAKE;
    for (let i = 0; i < 32; i++) out[at++] = Number.parseInt(bakeHash.slice(i * 2, i * 2 + 2), 16);
  }
  if (state !== undefined) {
    flags |= FLAG_WALLET;
    view.setFloat64(at, state.walletLm, true);
    at += 8;
    if (hasMask) {
      flags |= FLAG_PARCELS;
      out[at++] = state.nearParcelsMask!;
    }
    if (meta !== undefined) {
      flags |= FLAG_SIM_META;
      view.setUint16(at, meta.version, true);
      if (metaWide) {
        flags |= FLAG_SIM_META_WIDE;
        view.setUint32(at + 2, meta.bytes.byteLength, true);
      } else view.setUint16(at + 2, meta.bytes.byteLength, true);
      out.set(meta.bytes, at + metaHead);
      at += metaHead + meta.bytes.byteLength;
    }
    if (extras !== undefined) {
      flags |= FLAG_SIM_EXTRAS;
      view.setUint16(at, extras.version, true);
      view.setUint16(at + 2, extras.bytes.byteLength, true);
      out.set(extras.bytes, at + 4);
    }
  }
  out[0] = flags;
  return out;
}

/** Encodes a "room-v3" header (written now). Throws RangeError on a bad bake hash or state (nothing is written). */
export function encodeRoomHeaderV3(bakeHash: string | undefined, state: RoomHeaderState | undefined): Uint8Array {
  return encodeHeader(bakeHash, state, true);
}

/** Encodes a "room-v2" header (tests and tools; rooms write v3). Throws RangeError on a bad input or a `simMeta`. */
export function encodeRoomHeaderV2(bakeHash: string | undefined, state: RoomHeaderState | undefined): Uint8Array {
  return encodeHeader(bakeHash, state, false);
}

function decodeFlagged(blob: Uint8Array, allowed: number): DecodedRoomHeader | null {
  if (blob.byteLength < 1) return null;
  const flags = blob[0]!;
  if ((flags & ~allowed) !== 0) return null;
  const hasBake = (flags & FLAG_BAKE) !== 0;
  const hasWallet = (flags & FLAG_WALLET) !== 0;
  const hasMask = (flags & FLAG_PARCELS) !== 0;
  const hasMeta = (flags & FLAG_SIM_META) !== 0;
  const hasExtras = (flags & FLAG_SIM_EXTRAS) !== 0;
  const metaWide = (flags & FLAG_SIM_META_WIDE) !== 0;
  if (metaWide && !hasMeta) return null;
  const metaHead = metaWide ? 6 : 4;
  if (hasMask && !hasWallet) return null; // the mask only ever travels with the wallet
  if ((hasMeta || hasExtras) && !hasMask) return null; // META / extras only travel with the wallet and the mask
  const fixed = 1 + (hasBake ? 32 : 0) + (hasWallet ? 8 : 0) + (hasMask ? 1 : 0);
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  let metaLength = 0;
  let extrasLength = 0;
  let sectionAt = fixed;
  if (hasMeta) {
    if (blob.byteLength < sectionAt + metaHead) return null;
    metaLength = metaWide ? view.getUint32(sectionAt + 2, true) : view.getUint16(sectionAt + 2, true);
    if (metaLength < 1 || metaLength > ROOM_SIM_META_MAX_BYTES) return null;
    sectionAt += metaHead + metaLength;
  }
  const extrasAt = sectionAt;
  if (hasExtras) {
    if (blob.byteLength < sectionAt + 4) return null;
    extrasLength = view.getUint16(sectionAt + 2, true);
    if (extrasLength < 1 || extrasLength > ROOM_SIM_EXTRAS_MAX_BYTES) return null;
    sectionAt += 4 + extrasLength;
  }
  if (blob.byteLength !== sectionAt) return null;
  let at = 1;
  let bakeHash: string | null = null;
  if (hasBake) {
    bakeHash = hexOf(blob.subarray(at, at + 32));
    at += 32;
  }
  let state: RoomHeaderState | null = null;
  if (hasWallet) {
    const walletLm = view.getFloat64(at, true);
    at += 8;
    if (!Number.isFinite(walletLm) || walletLm < 0 || walletLm > ROOM_WALLET_MAX_LM) return null;
    if (!hasMask) state = { walletLm };
    else {
      const nearParcelsMask = blob[at++]!;
      let simMeta: RoomSimMeta | undefined;
      if (hasMeta) {
        const version = view.getUint16(at, true);
        if (version < 1) return null;
        // A copy: the section must not alias the driver's row buffer.
        simMeta = { version, bytes: blob.slice(at + metaHead, at + metaHead + metaLength) };
      }
      let simExtras: RoomSimExtras | undefined;
      if (hasExtras) {
        const version = view.getUint16(extrasAt, true);
        if (version < 1) return null;
        simExtras = { version, bytes: blob.slice(extrasAt + 4, extrasAt + 4 + extrasLength) };
      }
      state = {
        walletLm,
        nearParcelsMask,
        ...(simMeta === undefined ? {} : { simMeta }),
        ...(simExtras === undefined ? {} : { simExtras }),
      };
    }
  }
  return { bakeHash, state };
}

/** Decodes a v3 header; `null` when the bytes are not a well-formed v3 header (callers treat it as corrupt). */
export function decodeRoomHeaderV3(blob: Uint8Array): DecodedRoomHeader | null {
  return decodeFlagged(
    blob,
    FLAG_BAKE | FLAG_WALLET | FLAG_PARCELS | FLAG_SIM_META | FLAG_SIM_EXTRAS | FLAG_SIM_META_WIDE,
  );
}

/** Decodes the read-only "room-v2" header (no sim META section). */
export function decodeRoomHeaderV2(blob: Uint8Array): DecodedRoomHeader | null {
  return decodeFlagged(blob, FLAG_BAKE | FLAG_WALLET | FLAG_PARCELS);
}

/**
 * Decodes the read-only "room-v1" header (no parcel mask: a decoded state has `nearParcelsMask` undefined, which the
 * server treats as "wallet not restorable").
 */
export function decodeRoomHeaderV1(blob: Uint8Array): DecodedRoomHeader | null {
  return decodeFlagged(blob, FLAG_BAKE | FLAG_WALLET);
}

/** Decodes the read-only "room-v0" header (empty, or the 32-byte bake hash). */
export function decodeRoomHeaderV0(blob: Uint8Array): DecodedRoomHeader | null {
  if (blob.byteLength === 0) return { bakeHash: null, state: null };
  if (blob.byteLength === 32) return { bakeHash: hexOf(blob), state: null };
  return null;
}

function hexOf(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}
