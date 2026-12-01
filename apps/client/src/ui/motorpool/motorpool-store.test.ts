import { describe, expect, test } from "vitest";
import { createMotorPoolStore } from "./motorpool-store";

describe("motor pool store: where the panel was opened", () => {
  test("the HQ counter opens it without yard actions; the yard and the K toggle with them", () => {
    const s = createMotorPoolStore();
    s.setMotorPoolOpen(true, false);
    expect(s.getState()).toMatchObject({ open: true, atYard: false });
    s.setMotorPoolOpen(true, true);
    expect(s.getState()).toMatchObject({ open: true, atYard: true });
    s.setMotorPoolOpen(false);
    s.toggleMotorPool();
    expect(s.getState()).toMatchObject({ open: true, atYard: true });
    s.toggleMotorPool();
    s.setMotorPoolOpen(true);
    expect(s.getState().atYard).toBe(true);
  });
});
