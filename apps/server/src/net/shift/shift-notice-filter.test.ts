// Notice Board text filter: ordinary sentences pass (no cross-word or shortened-stem matches), blocked language and its
// spacing / repeat / leetspeak forms stay blocked.
import { describe, expect, it } from "vitest";
import { isNoticeTextBlocked } from "./shift-notice-filter";

describe("isNoticeTextBlocked", () => {
  it.each([
    "Night shift starts soon",
    "Good night",
    "The night cell is empty",
    "Polish it please",
    "Wash it",
    "push it east",
  ])("passes the reported phrase %j", (text) => {
    expect(isNoticeTextBlocked(text)).toBe(false);
  });

  it.each([
    "Scunthorpe crew on the east ridge",
    "Scunthorpe's crew",
    "Shiitake soup in the Break Room",
    "fire-retardant foam, flame retardant suits",
    "That was a swanky Roost",
    "Wankel-powered Rover",
    "a class act, assess the grass",
    "cockpit, peacock, Hancock, Dickens",
    "grapes for the therapist",
    "raccoon in a cocoon",
    "spices and Essex",
    "Nigeria, Niger and the Knight",
    "cash it in, finish it, crash italics",
    "Meet at plot 455 or 1 455",
    "It's done! Let's go! Push! It's clean!",
    "I do it, u do it, y r u a b c",
    "half-finished, push-it, as-is",
    "",
  ])("passes the innocent text %j", (text) => {
    expect(isNoticeTextBlocked(text)).toBe(false);
  });

  it.each([
    "fuck",
    "what the fucking hell",
    "bullshit",
    "you cunt",
    "nigger",
    "niggas",
    "such a bitch",
    "asshole",
    "you dick",
    "you dick!",
    "kys",
    "retarded",
    "wanker",
    "faggot",
  ])("blocks plain %j", (text) => {
    expect(isNoticeTextBlocked(text)).toBe(true);
  });

  it.each([
    "s h i t",
    "oh s h i t mate",
    "s  h - i . t",
    "f.u.c.k",
    "F U C K !",
    "n i g g e r",
    "a s s",
    "s h 1 t",
    "sh.it happens",
    "fu-ck",
    "ass-hole",
    "n-igger",
  ])("blocks the split form %j", (text) => {
    expect(isNoticeTextBlocked(text)).toBe(true);
  });

  it.each([
    "sh1t",
    "5h!t",
    "$hit",
    "b1tch",
    "a55hole",
    "@ss",
    "n1gg3r",
    "fuuuuck",
    "SHIIIIT",
    "niiiggggger",
    "diiick",
    "asss",
    "ｆｕｃｋ",
    "fück",
  ])("blocks the leet / repeated / folded form %j", (text) => {
    expect(isNoticeTextBlocked(text)).toBe(true);
  });

  it("extra words: substring and spaced / repeated forms, never across ordinary word boundaries", () => {
    const extra = ["zorg", " ", "1488"];
    expect(isNoticeTextBlocked("hello zorgon", extra)).toBe(true);
    expect(isNoticeTextBlocked("z o r g", extra)).toBe(true);
    expect(isNoticeTextBlocked("zooorg", extra)).toBe(true);
    expect(isNoticeTextBlocked("plot 1488", extra)).toBe(true);
    expect(isNoticeTextBlocked("quartz organ", extra)).toBe(false);
    expect(isNoticeTextBlocked("zorg")).toBe(false);
  });
});
