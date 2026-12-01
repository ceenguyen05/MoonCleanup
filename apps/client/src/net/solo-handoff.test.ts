import { describe, expect, test, vi } from "vitest";
import { createSoloHandoff, type HandoffLocalHost, type ReturnToSoloWait } from "./solo-handoff";

function setup(end: ReturnToSoloWait, opts: { patchOk?: boolean; announced?: boolean } = {}) {
  const requestReturnToSolo = vi.fn(() => true);
  const closeRoom = vi.fn();
  const restoreFromServer = vi.fn(() => Promise.resolve({ kind: "restored", generation: 7 }));
  const fetchMock = vi.fn(() => Promise.resolve(new Response("{}", { status: opts.patchOk === false ? 500 : 200 })));
  const resume = vi.fn();
  const host: HandoffLocalHost = { state: "suspended", suspend: () => Promise.reject(new Error("unused")), resume };
  const handoff = createSoloHandoff({
    httpUrl: "http://test",
    contractId: () => "c1",
    localHost: () => host,
    flush: () => Promise.resolve({ kind: "nothing_pending" }),
    restoreFromServer,
    accessToken: () => Promise.resolve("token"),
    openRoom: () => Promise.resolve(),
    room: () => ({
      requestReturnToSolo,
      waitReturned: () => Promise.resolve(end),
      returningToSolo: opts.announced ?? false,
    }),
    closeRoom,
    fetch: fetchMock,
  });
  return { handoff, requestReturnToSolo, closeRoom, restoreFromServer, fetchMock, resume };
}

describe("Return to solo", () => {
  test("a confirmed save closes the room and installs it", async () => {
    const h = setup("saved");
    expect(await h.handoff.returnToSolo()).toEqual({ ok: true, generation: 7 });
    expect(h.closeRoom).toHaveBeenCalledTimes(1);
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
  });

  test.each(["save_failed", "lost", "timeout"] as const)("%s keeps the room and downloads nothing", async (end) => {
    const h = setup(end);
    expect(await h.handoff.returnToSolo()).toEqual({ ok: false, why: "save_failed", detail: end });
    expect(h.closeRoom).not.toHaveBeenCalled();
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.restoreFromServer).not.toHaveBeenCalled();
    expect(h.handoff.busy).toBe(false);
  });

  test("a retry after a late announcement does not ask the closed room again", async () => {
    const h = setup("saved", { announced: true });
    expect((await h.handoff.returnToSolo()).ok).toBe(true);
    expect(h.requestReturnToSolo).not.toHaveBeenCalled();
  });

  test("a refused shift type change resumes the solo host", async () => {
    const h = setup("saved", { patchOk: false });
    expect(await h.handoff.returnToSolo()).toMatchObject({ ok: false, why: "patch" });
    expect(h.resume).toHaveBeenCalledTimes(1);
    expect(h.restoreFromServer).not.toHaveBeenCalled();
  });
});
