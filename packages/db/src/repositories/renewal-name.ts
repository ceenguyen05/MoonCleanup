// Name of a Renewal successor Contract: `<name> II`, `<name> III`, ... (a trailing upper-case roman numeral 1..38 or a
// trailing number is incremented). Capped at the shared Contract name length (32); the base is shortened to fit.
// Pure; used by both repositories so they agree.

export const RENEWAL_NAME_MAX = 32;

const ROMAN: readonly string[] = [
  "",
  "I",
  "II",
  "III",
  "IV",
  "V",
  "VI",
  "VII",
  "VIII",
  "IX",
  "X",
  "XI",
  "XII",
  "XIII",
  "XIV",
  "XV",
  "XVI",
  "XVII",
  "XVIII",
  "XIX",
  "XX",
  "XXI",
  "XXII",
  "XXIII",
  "XXIV",
  "XXV",
  "XXVI",
  "XXVII",
  "XXVIII",
  "XXIX",
  "XXX",
  "XXXI",
  "XXXII",
  "XXXIII",
  "XXXIV",
  "XXXV",
  "XXXVI",
  "XXXVII",
  "XXXVIII",
  "XXXIX",
];

const TRAILING_TOKEN = /^(.*\S)\s+(\S+)$/u;

function fit(base: string, suffix: string): string {
  const room = RENEWAL_NAME_MAX - suffix.length - 1;
  return `${base.slice(0, Math.max(1, room)).trimEnd()} ${suffix}`;
}

export function nextRenewalName(name: string): string {
  const trimmed = name.trim();
  const m = TRAILING_TOKEN.exec(trimmed);
  if (m !== null) {
    const base = m[1] ?? "";
    const token = m[2] ?? "";
    const roman = ROMAN.indexOf(token);
    if (roman >= 1 && roman < ROMAN.length - 1) return fit(base, ROMAN[roman + 1] ?? "II");
    if (/^\d{1,4}$/u.test(token)) return fit(base, String(Number(token) + 1));
  }
  return fit(trimmed, "II");
}
