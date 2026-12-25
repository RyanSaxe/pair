/**
 * Shared relative-age and message timestamp formatters for overlay surfaces.
 */

const MINUTE_MS = 60_000;
const HOUR_MIN = 60;
const DAY_MIN = 24 * HOUR_MIN;

const parseDate = (iso: string): Date | null => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms) : null;
};

export function formatMessageTimestamp(
  iso: string,
  now: Date = new Date(),
): string {
  const date = parseDate(iso);
  if (!date) return "";
  const sameYear = date.getFullYear() === now.getFullYear();
  const sameDay = date.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(undefined, {
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    ...(sameYear ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatFullTimestamp(iso: string): string {
  const date = parseDate(iso);
  if (!date) return "";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

/** Whole minutes from `iso` to `nowMs`, or null when `iso` isn't a date. */
function minutesSince(iso: string, nowMs: number): number | null {
  const date = parseDate(iso);
  return date && Math.max(0, Math.floor((nowMs - date.getTime()) / MINUTE_MS));
}

function formatMinutes(mins: number): string {
  if (mins < HOUR_MIN) return `${mins}m`;
  if (mins < DAY_MIN) return `${Math.floor(mins / HOUR_MIN)}h`;
  return `${Math.floor(mins / DAY_MIN)}d`;
}

function formatAge(iso: string, justNow: string): string {
  if (!iso) return "";
  const mins = minutesSince(iso, Date.now());
  return mins ? formatMinutes(mins) : justNow;
}

export const formatShortAge = (iso: string): string =>
  formatAge(iso, "just now");
export const formatCompactAge = (iso: string): string => formatAge(iso, "now");

export function formatRelativeAge(iso: string, nowMs = Date.now()): string {
  const mins = minutesSince(iso, nowMs);
  if (mins === null) return "";
  if (mins < 1) return "just now";
  const months = Math.floor(mins / (30 * DAY_MIN));
  return `${months > 0 ? `${months}mo` : formatMinutes(mins)} ago`;
}

export function formatUpdatedAgo(updatedAt: string, nowMs: number): string {
  const mins = minutesSince(updatedAt, nowMs);
  if (mins === null) return "";
  if (mins < 1) return "Updated just now";
  if (mins < HOUR_MIN) return `Updated ${mins} min ago`;
  const rest = mins % HOUR_MIN;
  const hours = `${Math.floor(mins / HOUR_MIN)} h`;
  return `Updated ${rest > 0 ? `${hours} ${rest} min` : hours} ago`;
}
