// Server-side text filter for free-text Notice Board posts (Break Room `notice_post`). The only text a player can show
// to the rest of a Contract, so it is checked here before the intent reaches the sim. Cold path (one post per
// cooldown). There is no shared profanity data file: this is a small built-in list plus optional extra words (the same
// lower-case `blockedNames` list the REST layer uses for display names).
//
// Folding: NFKD without marks, lower case, common leetspeak digits / symbols (only in chunks that hold a letter, so a
// number like "455" stays a number). Matching is per token and never across ordinary word boundaries ("wash it",
// "night shift"): stems match inside one token, short or ambiguous words only as a whole token. A pattern letter accepts
// repeats ("shiiit") but a doubled one needs at least two ("night" is not a slur). Two evasions join text: a run of
// single letters ("s h i t", "f.u.c.k") and a chunk split by punctuation ("sh.it"), the latter only when the joined chunk
// starts with a stem or is a blocked word. Innocent words that contain a stem (Scunthorpe, retardant) are listed in SAFE.

/** Stems blocked anywhere inside one token. */
const STEMS: readonly string[] = [
  "fuck",
  "shit",
  "cunt",
  "nigg",
  "bitch",
  "whore",
  "slut",
  "retard",
  "asshole",
  "bastard",
  "wank",
  "dickhead",
  "pussy",
  "faggot",
];

/** Words blocked only as a whole token. */
const WORDS: readonly string[] = [
  "dick",
  "cock",
  "piss",
  "fag",
  "fags",
  "tits",
  "twat",
  "prick",
  "rape",
  "rapist",
  "kys",
  "ass",
  "arse",
  "coon",
  "spic",
  "kike",
];

/** Whole tokens that contain a stem and are fine. */
const SAFE =
  /^(?:scunthorpe|shii?take|shih?tzus?|matsushita|mishits?|swank(?:y|s|ed|ier|iest)?|wankel|snigger(?:s|ed|ing)?|(?:fire|flame)?retardants?|pussycats?|pussyfoot(?:s|ed|ing)?)$/u;

const LEET: Readonly<Record<string, string>> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "8": "b",
  "@": "a",
  $: "s",
  "!": "i",
  "|": "i",
};
/** The same without the symbols that are also plain punctuation ("dick!" is the word plus an exclamation mark). */
const LEET_NO_PUNCTUATION: Readonly<Record<string, string>> = { ...LEET, "!": "!", "|": "|" };

/** Shortest joined run of single letters that is checked (the shortest blocked word). */
const RUN_MIN = 3;

const HAS_LETTER = /\p{L}/u;
const HAS_DIGIT = /\p{N}/u;
const NOT_LETTERS = /[^\p{L}]+/u;

/** Source of a pattern for `word` (letters only): every letter may repeat, a doubled letter needs at least two. */
function repeatable(word: string): string {
  return word.replace(/(\p{L})\1*/gu, (run: string, letter: string) =>
    run.length === 1 ? `${letter}+` : `${letter}{${run.length},}`,
  );
}

const STEM_SOURCE = STEMS.map(repeatable).join("|");
const STEM_ANYWHERE = new RegExp(STEM_SOURCE, "u");
const STEM_AT_START = new RegExp(`^(?:${STEM_SOURCE})`, "u");
const WHOLE_WORD = new RegExp(`^(?:${WORDS.map(repeatable).join("|")})$`, "u");

function normalize(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

function leet(text: string, map: Readonly<Record<string, string>>): string {
  let out = "";
  for (const ch of text) out += map[ch] ?? ch;
  return out;
}

const isBlockedToken = (token: string): boolean =>
  !SAFE.test(token) && (STEM_ANYWHERE.test(token) || WHOLE_WORD.test(token));

/** Every token, joined chunk and single-letter run of `base` is tested; `extra` patterns match like stems. */
function isBlockedWith(
  base: string,
  map: Readonly<Record<string, string>>,
  extra: RegExp | null,
  extraAtStart: RegExp | null,
): boolean {
  let run = "";
  let runHasLetter = false;
  const flush = (): boolean => {
    const joined = run;
    const real = runHasLetter && joined.length >= RUN_MIN;
    run = "";
    runHasLetter = false;
    return real && (isBlockedToken(joined) || extra?.test(joined) === true);
  };
  for (const chunk of base.split(/\s+/u)) {
    if (!HAS_LETTER.test(chunk)) {
      // Punctuation alone never breaks a run ("s - h - i - t"); a lone digit or symbol may stand for a letter in one.
      const asLetter = leet(chunk, map);
      if (asLetter.length === 1 && HAS_LETTER.test(asLetter)) run += asLetter;
      else if (HAS_DIGIT.test(chunk) && flush()) return true;
      continue;
    }
    const tokens = leet(chunk, map)
      .split(NOT_LETTERS)
      .filter((t) => t.length > 0);
    let safe = false;
    for (const token of tokens) {
      if (token.length === 1) {
        run += token;
        runHasLetter = true;
        continue;
      }
      if (flush()) return true;
      if (SAFE.test(token)) safe = true;
      else if (isBlockedToken(token)) return true;
      if (extra?.test(token) === true) return true;
    }
    if (tokens.length > 1 && !safe) {
      const joined = tokens.join("");
      if (!SAFE.test(joined) && (STEM_AT_START.test(joined) || WHOLE_WORD.test(joined))) return true;
      if (extraAtStart?.test(joined) === true) return true;
    }
  }
  return flush();
}

/**
 * True when `text` (already sanitised) contains blocked language. `extra` are additional lower-case substrings (blocked
 * names / words), matched against the folded text and, from 3 letters on, like the built-in stems.
 */
export function isNoticeTextBlocked(text: string, extra: readonly string[] = []): boolean {
  const base = normalize(text);
  const folded = leet(base, LEET);
  const sources: string[] = [];
  for (const word of extra) {
    const w = leet(normalize(word.trim()), LEET);
    if (w.length === 0) continue;
    if (folded.includes(w)) return true;
    const letters = w.replace(/[^\p{L}]+/gu, "");
    if (letters.length >= RUN_MIN) sources.push(repeatable(letters));
  }
  const any = sources.length === 0 ? null : new RegExp(sources.join("|"), "u");
  const atStart = sources.length === 0 ? null : new RegExp(`^(?:${sources.join("|")})`, "u");
  return isBlockedWith(base, LEET, any, atStart) || isBlockedWith(base, LEET_NO_PUNCTUATION, any, atStart);
}
