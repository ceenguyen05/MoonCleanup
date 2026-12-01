// Saves a PNG blob as a browser download. No allocation per frame: runs once per photo.

import { photoFileName } from "./photo-math";

export function downloadBlob(win: Window, blob: Blob, when: Date): void {
  const url = URL.createObjectURL(blob);
  const a = win.document.createElement("a");
  a.href = url;
  a.download = photoFileName(when);
  a.rel = "noopener";
  a.style.display = "none";
  win.document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the browser time to start the download before the URL is released.
  win.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
