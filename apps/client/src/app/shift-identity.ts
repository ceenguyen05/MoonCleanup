// Shift identity writer (composition glue): own slot, role and shift type of an open online room into the UI `shift`
// slice (`mySlot`, `myRole`, `shiftType`). The HUD writer owns ready / contractId / elapsedS; nothing else wrote the slot
// or the role, so a joined player's readouts and the Holder-only UI read the Solo defaults. Online hosts only: the
// listener exists while a remote host is bound, solo binds nothing. When the host goes away (room closed, return to
// solo, failure) the slice returns to the Solo defaults and the invite code is dropped.

import type { RoomHost, RoomHostService, ShiftStateView, UiAction, UiStore, Unsubscribe } from "@moon-cleanup/shared";

export interface ShiftIdentityOptions {
  readonly store: Pick<UiStore, "dispatch">;
  /** Own player id in the open room (the roster's self row), or null when unknown. */
  readonly selfPlayerId: () => string | null;
}

export class ShiftIdentityWriter {
  private host: RoomHost | null = null;
  private offHost: Unsubscribe[] = [];
  private dirty = false;

  constructor(private readonly options: ShiftIdentityOptions) {}

  follow(service: RoomHostService): Unsubscribe {
    this.bind(service.current);
    return service.onChange((host) => this.bind(host));
  }

  dispose(): void {
    this.bind(null);
  }

  private bind(host: RoomHost | null): void {
    if (host === this.host) return;
    for (const off of this.offHost) off();
    this.offHost = [];
    if (this.host?.kind === "remote") this.reset();
    this.host = host;
    if (host === null || host.kind !== "remote") return;
    this.offHost.push(
      host.onShiftState((view) => this.write(view)),
      host.onStateChange(() => {
        if (this.host !== null && (this.host.state === "closed" || this.host.state === "failed")) this.reset();
      }),
    );
  }

  private write(view: ShiftStateView): void {
    const id = this.options.selfPlayerId();
    const me = id === null ? undefined : view.players.find((p) => p.playerId === id);
    const patch: Extract<UiAction, { type: "shift.set" }>["patch"] = {
      ...(me === undefined ? {} : { mySlot: me.slot, myRole: me.role === "holder" ? "holder" : "staff" }),
      // The UI knows Solo and Private Shifts; an Open Shift leaves the other writers' value alone.
      ...(view.shiftType === "open" ? {} : { shiftType: view.shiftType }),
      // Only the Holder has an invite code to show; anyone else (or a solo shift) clears it.
      ...(view.shiftType === "private" ? {} : { inviteCode: null }),
    };
    this.dirty = true;
    this.options.store.dispatch({ type: "shift.set", patch });
  }

  private reset(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.options.store.dispatch({
      type: "shift.set",
      patch: { mySlot: 0, myRole: "holder", shiftType: "solo", inviteCode: null },
    });
  }
}
