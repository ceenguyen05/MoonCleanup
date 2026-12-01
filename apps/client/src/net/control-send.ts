// Client-side validation of outbound control messages: the zod payload schema of the catalog entry (the same schema the
// server parses with) runs before anything is sent, so a malformed payload is dropped here instead of costing a server
// violation. Only ACTIVE client-to-server control messages with a schema are accepted. Cold path (rare control sends).

import { Channel, Direction, MESSAGE_CATALOG, MessageStatus, PAYLOAD_SCHEMAS } from "@moon-cleanup/shared";

interface SafeParser {
  safeParse(value: unknown): { success: boolean; data?: unknown };
}

let table: ReadonlyMap<string, SafeParser> | null = null;

/** type id -> schema of every active client-to-server control message (built on first use, cached). */
function outboundTable(): ReadonlyMap<string, SafeParser> {
  if (table !== null) return table;
  const map = new Map<string, SafeParser>();
  const schemas = PAYLOAD_SCHEMAS as Partial<Record<string, SafeParser>>;
  for (const [name, m] of Object.entries(MESSAGE_CATALOG)) {
    if (m.channel !== Channel.Control || m.direction !== Direction.ClientToServer || m.status !== MessageStatus.Active)
      continue;
    const schema = schemas[name];
    if (schema !== undefined) map.set(m.id, schema);
  }
  table = map;
  return map;
}

export type ValidatedControl = { readonly ok: true; readonly payload: unknown } | { readonly ok: false };

/**
 * Validates `payload` for control message `type`. On success the parsed (defaults applied, unknown keys stripped) payload is
 * returned; a payload the schema refuses is `{ ok: false }`. A type with no ACTIVE schema yet (messages still RESERVED in
 * the catalog, e.g. build routing in flight) passes through unchanged: the server edge still validates it. Never throws.
 */
export function validateControlPayload(type: string, payload: unknown): ValidatedControl {
  const schema = outboundTable().get(type);
  if (schema === undefined) return { ok: true, payload };
  const r = schema.safeParse(payload);
  return r.success ? { ok: true, payload: r.data } : { ok: false };
}
