import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import { formatDurationMs, formatRelativeAge } from "../shared/time-format.ts";

const ICON_BODIES = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  cross: '<path d="M18 6 6 18M6 6l12 12"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  updown: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  download:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
} as const;

export type IconName = keyof typeof ICON_BODIES;

export function iconSvg(name: IconName): string {
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON_BODIES[name]}</svg>`;
}

export const PULSE = '<span class="pk-pulse" aria-hidden="true"></span>';
export const CHEVRON = `<span class="pair-disclosure-chevron" aria-hidden="true">${iconSvg("down")}</span>`;

const DOT_ICONS: Readonly<Record<string, IconName>> = {
  done: "check",
  error: "cross",
  clock: "clock",
};

/** The status mark beside a step or page: a pulse while it runs, else an icon. */
export function statusDot(
  kind: "pair-step-ic" | "pair-prog-ic",
  status: "running" | "done" | "error" | "queued" | "clock" | "idle",
): string {
  if (status === "running") return PULSE;
  const icon = DOT_ICONS[status];
  return `<span class="${kind} ${status}" aria-hidden="true">${icon ? iconSvg(icon) : ""}</span>`;
}

/** Elapsed time that the client keeps ticking. Empty for a missing date. */
export function elapsedTime(
  className: string,
  startedAt: string | undefined,
  nowMs = Date.now(),
): string {
  const start = startedAt ? Date.parse(startedAt) : Number.NaN;
  if (!startedAt || Number.isNaN(start)) return "";
  return `<time class="${className}" data-started-at="${escapeHtml(startedAt)}">${escapeHtml(formatDurationMs(nowMs - start))}</time>`;
}

export function relativeTime(className: string, at: string): string {
  return at
    ? `<time class="${className}" data-rel-at="${escapeHtml(at)}">${formatRelativeAge(at)}</time>`
    : "";
}

export function paragraph(className: string, text: string | undefined): string {
  return text ? `<p class="${className}">${escapeHtml(text)}</p>` : "";
}

export function countLabel(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}
