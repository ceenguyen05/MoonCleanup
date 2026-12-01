// Delivers the Flare Beacon route to the player: clipboard first, a file download when the clipboard is missing or refuses
// (insecure context, permission denied, old browser). The only DOM / browser-API code of the Survey panel.

import { routePayload, type RouteFormat, type SurveyBeacon } from "./survey-model";
import { SURVEY_STRINGS as S } from "./survey-strings";

export type ExportOutcome = "copied" | "copied_fallback" | "downloaded" | "failed" | "none";

/** Triggers a browser download of `text` (object URL on a temporary anchor). Returns false when no DOM is available. */
export function downloadText(text: string, mime: string, fileName: string): boolean {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function")
    return false;
  try {
    const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.rel = "noopener";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard !== undefined &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "0";
    area.style.left = "0";
    area.style.opacity = "0";
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    previous?.focus({ preventScroll: true });
    return ok;
  } catch {
    return false;
  }
}

/** Copies the route; when that fails, downloads it. */
export async function copyRoute(beacons: readonly SurveyBeacon[], format: RouteFormat): Promise<ExportOutcome> {
  if (beacons.length === 0) return "none";
  const payload = routePayload(beacons, format);
  if (await copyText(payload.text)) return "copied";
  return downloadText(payload.text, payload.mime, `${S.fileName}.${payload.ext}`) ? "copied_fallback" : "failed";
}

/** Always downloads the route. */
export function downloadRoute(beacons: readonly SurveyBeacon[], format: RouteFormat): ExportOutcome {
  if (beacons.length === 0) return "none";
  const payload = routePayload(beacons, format);
  return downloadText(payload.text, payload.mime, `${S.fileName}.${payload.ext}`) ? "downloaded" : "failed";
}

export function outcomeText(outcome: ExportOutcome): string {
  switch (outcome) {
    case "copied":
      return S.copied;
    case "copied_fallback":
      return S.copiedFallback;
    case "downloaded":
      return S.downloaded;
    case "none":
      return S.exportNone;
    default:
      return S.exportFailed;
  }
}
