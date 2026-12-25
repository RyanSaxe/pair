import {
  formatCompactRelativeTime,
  formatElapsedMs,
  formatRelativeAge,
} from "../shared/time-format.ts";

const FORMATS = {
  "data-started-at": (iso, now) => formatElapsedMs(now - Date.parse(iso)),
  "data-rel-at": formatRelativeAge,
  "data-rev-rel-at": formatCompactRelativeTime,
} satisfies Record<string, (iso: string, nowMs: number) => string>;

export function tickLiveTimes(): void {
  const now = Date.now();
  for (const [attr, format] of Object.entries(FORMATS)) {
    for (const el of document.querySelectorAll(`time[${attr}]`)) {
      const next = format(el.getAttribute(attr) ?? "", now);
      if (next && el.textContent !== next) el.textContent = next;
    }
  }
}
