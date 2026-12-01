// STRUCTURES save section codec (SAVE_SECTION_ID.STRUCTURES, section version SAVE_STRUCTURES_SECTION_VERSION). The
// decoded form is the shared `SaveStructuresSection`; the body is a compact little-endian record stream:
//   u16 pieceTableCount, pieceTableCount x (u8 byteLength, ASCII bytes), u16 recordCount, recordCount x 23 bytes:
//   u32 structureId, u16 pieceIndex, u32 plotId, i16 u, i16 v, u8 rotStep, u8 finish, u8 ownerSlot, u8 tint,
//   u8 mirror, i32 hCm (0x7fffffff = null).
// About 23 bytes per piece (about 94 KB for the 4096 cap). Pure: no DOM, no Node.

import {
  SAVE_STRUCTURES_MAX,
  SAVE_STRUCTURES_SECTION_VERSION,
  type SaveStructureRecord,
  type SaveStructuresSection,
} from "@moon-cleanup/shared";

export { SAVE_STRUCTURES_SECTION_VERSION as SIM_CHECKPOINT_STRUCTURES_VERSION };

const RECORD_BYTES = 23;
const H_NULL = 0x7fffffff;

export function encodeCheckpointStructures(section: SaveStructuresSection): Uint8Array {
  const recs = section.structures;
  const table: string[] = [];
  const index = new Map<string, number>();
  for (const r of recs) {
    if (!index.has(r.pieceId)) {
      index.set(r.pieceId, table.length);
      table.push(r.pieceId);
    }
  }
  let size = 2 + 2;
  for (const id of table) size += 1 + id.length;
  size += recs.length * RECORD_BYTES;
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  let at = 0;
  v.setUint16(at, table.length, true);
  at += 2;
  for (const id of table) {
    out[at++] = id.length;
    for (let i = 0; i < id.length; i++) out[at++] = id.charCodeAt(i) & 0x7f;
  }
  v.setUint16(at, recs.length, true);
  at += 2;
  for (const r of recs) {
    v.setUint32(at, r.structureId, true);
    v.setUint16(at + 4, index.get(r.pieceId)!, true);
    v.setUint32(at + 6, r.plotId, true);
    v.setInt16(at + 10, r.localCm[0], true);
    v.setInt16(at + 12, r.localCm[1], true);
    out[at + 14] = r.rotStep;
    out[at + 15] = r.finish;
    out[at + 16] = r.ownerSlot;
    out[at + 17] = r.tint;
    out[at + 18] = r.mirror ? 1 : 0;
    v.setInt32(at + 19, r.hCm === null ? H_NULL : r.hCm, true);
    at += RECORD_BYTES;
  }
  return out;
}

/** Decodes a STRUCTURES body; null when malformed (truncated, trailing bytes, bad counts or ranges). */
export function decodeCheckpointStructures(bytes: Uint8Array): SaveStructuresSection | null {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const tc = v.getUint16(at, true);
  at += 2;
  const table: string[] = [];
  for (let i = 0; i < tc; i++) {
    if (at >= bytes.length) return null;
    const len = bytes[at++]!;
    if (len === 0 || at + len > bytes.length) return null;
    let s = "";
    for (let k = 0; k < len; k++) s += String.fromCharCode(bytes[at + k]!);
    at += len;
    table.push(s);
  }
  if (at + 2 > bytes.length) return null;
  const n = v.getUint16(at, true);
  at += 2;
  if (n > SAVE_STRUCTURES_MAX || at + n * RECORD_BYTES !== bytes.length) return null;
  const structures: SaveStructureRecord[] = [];
  for (let i = 0; i < n; i++) {
    const pieceId = table[v.getUint16(at + 4, true)];
    const rot = bytes[at + 14]!;
    const finish = bytes[at + 15]!;
    const owner = bytes[at + 16]!;
    const tint = bytes[at + 17]!;
    const h = v.getInt32(at + 19, true);
    if (pieceId === undefined || rot > 23 || finish > 7 || owner > 31 || tint > 35) return null;
    structures.push({
      structureId: v.getUint32(at, true),
      pieceId,
      plotId: v.getUint32(at + 6, true),
      localCm: [v.getInt16(at + 10, true), v.getInt16(at + 12, true)],
      rotStep: rot,
      finish,
      ownerSlot: owner,
      hCm: h === H_NULL ? null : h,
      tint,
      mirror: bytes[at + 18] === 1,
    });
    at += RECORD_BYTES;
  }
  return { schemaVersion: SAVE_STRUCTURES_SECTION_VERSION, structures };
}
