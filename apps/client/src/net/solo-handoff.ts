// Open Solo to friends / Return to solo (M1-W8-T07, netcode.md 19.3, ADR-0031). Cold path only: runs on an explicit
// Holder action, never per frame, constructs nothing until called. All side effects go through injected ports so the
// composition root (boot) wires the Solo host, the checkpoint sync, the online hooks and the guest account.
//
// Open to friends: suspend the worker (final local checkpoint "handoff") -> upload it (flush must be accepted or have
// nothing pending) -> PATCH /v1/contracts/:id {shiftType: "private"} -> open the room (REST join + WebSocket; the server
// room loads that save on its normal create path). Any failure before the room opens resumes the worker and puts the
// Contract back to solo.
// Return to solo: send `set_shift_type {solo}` -> the server writes the final room checkpoint, announces
// `shift_type_changed {solo}`, releases the lease and closes every client (4108) -> close the remote host -> PATCH {shiftType: "solo"} -> download the newest
// server save into the local store and boot a fresh worker from it (the sync install port). Without that announcement nothing is saved:
// the room stays open and no older save is downloaded.

import type { LocalCheckpointMeta, ShiftType } from "@moon-cleanup/shared";

export type HandoffFlush =
  | { readonly kind: "accepted"; readonly generation: number }
  | { readonly kind: "nothing_pending" }
  | { readonly kind: string };

export type HandoffRestore = { readonly kind: "restored"; readonly generation: number } | { readonly kind: string };

/** The suspended / resumable Solo host (sim-host LocalRoomHost satisfies it). */
export interface HandoffLocalHost {
  readonly state: string;
  suspend(): Promise<LocalCheckpointMeta>;
  resume(): void;
}

/**
 * How the wait for Return to solo ended: `saved` = the server stored the final checkpoint, `save_failed` = it could not
 * and the room stays open, `lost` = the connection ended without the announcement, `timeout` = no answer yet.
 */
export type ReturnToSoloWait = "saved" | "save_failed" | "lost" | "timeout";

/** What the handoff needs from the open remote room. */
export interface HandoffRoomPort {
  /** Sends `set_shift_type {shiftType: "solo"}` (Holder only). False when not joined. */
  requestReturnToSolo(): boolean;
  /** Resolves once the server closed or refused Return to solo (or after `timeoutMs`). */
  waitReturned(timeoutMs: number): Promise<ReturnToSoloWait>;
  /** True once the server announced the shift is saved and going back to solo. */
  readonly returningToSolo: boolean;
}

export interface SoloHandoffDeps {
  readonly httpUrl: string;
  readonly contractId: () => string;
  /** The running Solo host, or null (not running / not local). */
  readonly localHost: () => HandoffLocalHost | null;
  readonly flush: (contractId: string) => Promise<HandoffFlush>;
  readonly restoreFromServer: (contractId: string) => Promise<HandoffRestore>;
  readonly accessToken: (forceRefresh: boolean) => Promise<string | null>;
  /** Opens the authoritative room (REST join + socket). Resolves once the open call returned (not necessarily joined). */
  readonly openRoom: (contractId: string, accessToken: string) => Promise<void>;
  /** The open room, or null. */
  readonly room: () => HandoffRoomPort | null;
  /** Closes the remote host and republishes the previous (local) host. */
  readonly closeRoom: () => void;
  readonly fetch?: typeof fetch;
  readonly onProblem?: (source: string, error: unknown) => void;
}

export type OpenToFriendsResult =
  | { readonly ok: true; readonly generation: number | null; readonly inviteCode: string | null }
  | {
      readonly ok: false;
      readonly why: "busy" | "no_host" | "suspend" | "upload" | "auth" | "patch" | "open";
      readonly detail?: string;
    };

export type ReturnToSoloResult =
  | { readonly ok: true; readonly generation: number }
  | {
      readonly ok: false;
      readonly why: "busy" | "no_room" | "refused" | "save_failed" | "auth" | "patch" | "download";
      readonly detail?: string;
    };

/** How long Return to solo waits for the server's final checkpoint and close. */
export const RETURN_TO_SOLO_CLOSE_TIMEOUT_MS = 20_000;

export interface SoloHandoff {
  readonly busy: boolean;
  openToFriends(): Promise<OpenToFriendsResult>;
  returnToSolo(): Promise<ReturnToSoloResult>;
}

export function createSoloHandoff(deps: SoloHandoffDeps): SoloHandoff {
  const doFetch = deps.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  let busy = false;

  async function patchShiftType(
    contractId: string,
    shiftType: ShiftType,
  ): Promise<{ ok: true; inviteCode: string | null } | { ok: false; why: "auth" | "patch"; detail: string }> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await deps.accessToken(attempt > 0);
      if (token === null) return { ok: false, why: "auth", detail: "no access token" };
      let res: Response;
      try {
        res = await doFetch(`${deps.httpUrl}/v1/contracts/${encodeURIComponent(contractId)}`, {
          method: "PATCH",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ shiftType }),
        });
      } catch (error) {
        return { ok: false, why: "patch", detail: String(error) };
      }
      if (res.status === 401 && attempt === 0) continue;
      if (!res.ok) return { ok: false, why: "patch", detail: `status ${res.status}` };
      let inviteCode: string | null = null;
      try {
        const body = (await res.json()) as { inviteCode?: unknown };
        if (typeof body.inviteCode === "string") inviteCode = body.inviteCode;
      } catch {
        // body is optional for the handoff
      }
      return { ok: true, inviteCode };
    }
    return { ok: false, why: "auth", detail: "token refused" };
  }

  async function openToFriends(): Promise<OpenToFriendsResult> {
    if (busy) return { ok: false, why: "busy" };
    const host = deps.localHost();
    if (host === null || host.state !== "running") return { ok: false, why: "no_host" };
    busy = true;
    const contractId = deps.contractId();
    let patched = false;
    try {
      // 1. Final local checkpoint + worker stopped: nothing changes locally after this point.
      try {
        await host.suspend();
      } catch (error) {
        return { ok: false, why: "suspend", detail: String(error) };
      }
      // 2. Upload (must be accepted, generation in sync).
      const flushed = await deps.flush(contractId);
      if (flushed.kind !== "accepted" && flushed.kind !== "nothing_pending") {
        host.resume();
        return { ok: false, why: "upload", detail: flushed.kind };
      }
      // 3. shiftType -> private (also draws the invite code for the Holder).
      const patch = await patchShiftType(contractId, "private");
      if (!patch.ok) {
        host.resume();
        return { ok: false, why: patch.why, detail: patch.detail };
      }
      patched = true;
      // 4. REST join + room (the room restores the save just uploaded).
      const token = await deps.accessToken(false);
      if (token === null) throw Object.assign(new Error("no access token"), { why: "auth" });
      await deps.openRoom(contractId, token);
      if (deps.room() === null) throw new Error("room did not open");
      return {
        ok: true,
        generation: "generation" in flushed ? flushed.generation : null,
        inviteCode: patch.inviteCode,
      };
    } catch (error) {
      deps.onProblem?.("open to friends", error);
      deps.closeRoom();
      if (patched) await patchShiftType(contractId, "solo").catch(() => undefined);
      host.resume();
      return { ok: false, why: "open", detail: String(error) };
    } finally {
      busy = false;
    }
  }

  async function returnToSolo(): Promise<ReturnToSoloResult> {
    if (busy) return { ok: false, why: "busy" };
    const room = deps.room();
    if (room === null) return { ok: false, why: "no_room" };
    busy = true;
    const contractId = deps.contractId();
    try {
      // 1. The room writes the final checkpoint, tells its members, releases the lease, then closes. A retry after a
      //    late answer finds the announcement already there.
      if (!room.returningToSolo && !room.requestReturnToSolo()) {
        return { ok: false, why: "refused", detail: "not joined" };
      }
      const end = await room.waitReturned(RETURN_TO_SOLO_CLOSE_TIMEOUT_MS);
      if (end !== "saved") {
        deps.onProblem?.("return to solo", new Error(`final checkpoint not confirmed: ${end}`));
        return { ok: false, why: "save_failed", detail: end };
      }
      deps.closeRoom();
      // 2. shiftType -> solo (new REST joins are refused from here on).
      const patch = await patchShiftType(contractId, "solo");
      if (!patch.ok) {
        deps.localHost()?.resume();
        return { ok: false, why: patch.why, detail: patch.detail };
      }
      // 3. Download the newest save; the install port stops the suspended host and boots a fresh one from it.
      const restored = await deps.restoreFromServer(contractId);
      if (restored.kind !== "restored" || !("generation" in restored)) {
        // Keep playing locally from the pre-handoff copy rather than leaving no host.
        deps.localHost()?.resume();
        return { ok: false, why: "download", detail: restored.kind };
      }
      return { ok: true, generation: restored.generation };
    } catch (error) {
      deps.onProblem?.("return to solo", error);
      deps.localHost()?.resume();
      return { ok: false, why: "download", detail: String(error) };
    } finally {
      busy = false;
    }
  }

  return {
    get busy() {
      return busy;
    },
    openToFriends,
    returnToSolo,
  };
}
