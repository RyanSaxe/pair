import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import { formatDurationMs } from "../shared/time-format.ts";
import {
  CHEVRON,
  countLabel,
  elapsedTime,
  paragraph,
  relativeTime,
  statusDot,
} from "./markup.ts";

const MAX_LOG_ROWS = 8;

export interface RoundProgressItem {
  readonly id: string;
  readonly title: string;
  readonly state: "done" | "now" | "queued";
  readonly href?: string;
  readonly note?: string;
  readonly startedAt?: string;
  readonly updatedAt?: string;
}

export interface RoundProgressCardInput {
  readonly roundNumber?: number;
  readonly title?: string;
  readonly startedAt?: string;
  readonly items: readonly RoundProgressItem[];
  readonly threadItems?: readonly RoundProgressItem[];
  readonly nowMs?: number;
}

export interface RoundTimingSummaryInput {
  readonly roundNumber: number;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly pages: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly startedAt?: string;
    readonly publishedAt?: string;
  }>;
}

export interface InProgressPageCardInput {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly progressNote?: string;
  readonly startedAt?: string;
  readonly updatedAt: string;
  readonly progressLog?: ReadonlyArray<{
    readonly at: string;
    readonly note: string;
  }>;
}

function isSafeHref(href: string): boolean {
  return /^(?:\/(?!\/)|https?:\/\/)/i.test(href);
}

function renderRowMeta(item: RoundProgressItem, nowMs: number): string {
  const label = { done: "Done", queued: "Queued", now: "Building" }[item.state];
  const elapsed =
    item.state === "now"
      ? elapsedTime("pair-prog-meta", item.startedAt ?? item.updatedAt, nowMs)
      : "";
  return elapsed || `<span class="pair-prog-meta">${label}</span>`;
}

function renderRow(item: RoundProgressItem, nowMs: number): string {
  const { state } = item;
  const id = escapeHtml(item.id);
  const title = escapeHtml(item.title);
  const href = item.href?.trim() ?? "";
  const titleEl =
    state !== "queued" && isSafeHref(href)
      ? `<a class="pair-prog-title pair-prog-link" href="${escapeHtml(href)}">${title}</a>`
      : `<span class="pair-prog-title">${title}</span>`;
  const note = state === "now" ? item.note?.trim() : "";
  return `<li class="pair-prog-row" data-page-id="${id}" data-state="${state}" data-key="${id}">
  ${statusDot("pair-prog-ic", state === "now" ? "running" : state)}${titleEl}${renderRowMeta(item, nowMs)}${paragraph("pair-prog-note", note)}
</li>`;
}

function renderRows(
  items: readonly RoundProgressItem[],
  nowMs: number,
  extraClass = "",
): string {
  if (items.length === 0) return "";
  const rows = items.map((item) => renderRow(item, nowMs)).join("\n");
  return `<ul class="pair-prog-list${extraClass}">${rows}</ul>`;
}

export function renderIdleWorkProgressCard(
  recentItems: readonly RoundProgressItem[],
): string {
  const label = `${statusDot("pair-prog-ic", "idle")}
    <span class="pair-round-progress-title is-idle">No agents currently working</span>`;
  if (recentItems.length === 0) {
    return `<div class="pair-card pair-round-progress is-idle" data-round-progress="idle" data-key="idle">
  <div class="pair-round-progress-head is-idle">
    ${label}
  </div>
</div>`;
  }
  return `<details class="pair-card pair-round-progress is-idle" data-round-progress="idle" data-key="idle-recent">
  <summary class="pair-round-progress-head">
    ${label}
    <span class="pair-round-progress-count">${recentItems.length} recent</span>
    ${CHEVRON}
  </summary>
  ${renderRows(recentItems, Date.now())}
</details>`;
}

function resolveProgressTitle(input: RoundProgressCardInput): string {
  const { title, roundNumber } = input;
  if (title) return title;
  return roundNumber === undefined
    ? "Building round"
    : `Building Round ${roundNumber}`;
}

export function renderRoundProgressCard(input: RoundProgressCardInput): string {
  const { items, roundNumber, nowMs = Date.now(), threadItems = [] } = input;
  const all = [...items, ...threadItems];
  const isRunning = all.some((item) => item.state === "now");
  const count =
    all.length > 1
      ? `<span class="pair-round-progress-count">${all.length} items</span>`
      : "";
  const divider =
    items.length > 0 && threadItems.length > 0
      ? '<div class="pair-prog-divider"><span>Threads</span></div>'
      : "";
  const idAttr =
    roundNumber === undefined ? "" : ` id="round-progress-r${roundNumber}"`;
  return `<details${idAttr} class="pair-card pair-round-progress" data-round-progress="active" data-key="active"${isRunning ? " open" : ""}>
  <summary class="pair-round-progress-head">
    ${statusDot("pair-prog-ic", isRunning ? "running" : "done")}
    <span class="pair-round-progress-title">${escapeHtml(resolveProgressTitle(input))}</span>
    ${count}
    ${elapsedTime("pair-round-elapsed", input.startedAt, nowMs)}
    ${CHEVRON}
  </summary>
  ${renderRows(items, nowMs)}${divider}${renderRows(threadItems, nowMs, " pair-prog-threads")}
</details>`;
}

function formatSpan(
  startedAt: string | undefined,
  endedAt: string | undefined,
  fallback: string,
): string {
  const ms = Date.parse(endedAt ?? "") - Date.parse(startedAt ?? "");
  return escapeHtml(ms >= 0 ? formatDurationMs(ms) : fallback);
}

export function renderRoundTimingSummary(
  input: RoundTimingSummaryInput,
): string {
  const { roundNumber, pages } = input;
  const total = formatSpan(input.startedAt, input.completedAt, "< 1s");
  const done = statusDot("pair-step-ic", "done");
  const rows = pages.map(
    (page) =>
      `<li class="pair-round-summary-row">${done}<span class="pair-prog-title">${escapeHtml(page.title)}</span><span class="pair-prog-meta">${formatSpan(page.startedAt, page.publishedAt, "published")}</span></li>`,
  );
  return `<details id="round-timing-r${roundNumber}" class="pair-round-summary" data-key="summary">
  <summary class="pair-round-summary-head">
    ${done}
    <span class="pair-round-summary-label">Round ${roundNumber} · ${countLabel(pages.length, "page")} built in ${total}</span>
    ${CHEVRON}
  </summary>
  <ul class="pair-round-summary-list">${rows.join("\n")}</ul>
</details>`;
}

/** Stands in for a page the agent has queued or is still writing. */
export function renderInProgressPageCard(
  page: InProgressPageCardInput,
): string {
  const isStarted = page.status === "started";
  const note =
    page.progressNote ??
    (isStarted
      ? "The agent is writing this page now."
      : "This page is queued for the current round.");
  const startedAt = page.startedAt ?? (isStarted ? page.updatedAt : undefined);
  const elapsed =
    elapsedTime("pair-loading-elapsed", startedAt) ||
    '<span class="pair-loading-state">Queued</span>';
  const rows = (page.progressLog ?? [])
    .slice(-MAX_LOG_ROWS)
    .map(
      (entry) =>
        `<li class="pair-loading-log-row" data-key="${escapeHtml(`${entry.at}:${entry.note}`)}">${relativeTime("pair-loading-log-time", entry.at)}<span class="pair-loading-log-note">${escapeHtml(entry.note)}</span></li>`,
    )
    .join("");
  return `<section class="pair-loading-card" data-page-id="${escapeHtml(page.id)}" data-page-status="${escapeHtml(page.status)}">
  <div class="pair-loading-head">
    ${statusDot("pair-step-ic", isStarted ? "running" : "clock")}
    <h2>${escapeHtml(page.title)}</h2>
    ${elapsed}
  </div>
  ${paragraph("pair-loading-note", note)}
  ${rows ? `<ul class="pair-loading-log">${rows}</ul>` : ""}
</section>`;
}
