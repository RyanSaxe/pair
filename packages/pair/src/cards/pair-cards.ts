import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import type { LiveRun } from "@ryansaxe/pair-protocol/overlay-types";
import type {
  PairAgreedItem,
  PairAgreedTask,
  PairProposal,
  PairProposalImage,
  PairWorkStep,
} from "../session-types.ts";
import {
  PROPOSAL_MENU_OPTIONS,
  PROPOSAL_PRIMARY_LABELS,
  WORK_CARD_STATUS_LABELS,
  formatDurationMs,
  formatRelativeAge,
  resolveWorkCardBadgeClass,
} from "../shared/work-copy.ts";
import type {
  ProposalPrimaryAction,
  WorkCardStatusKind,
  WorkTabId,
} from "../shared/work-copy.ts";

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

const PULSE = '<span class="pk-pulse" aria-hidden="true"></span>';
const CHEVRON = `<span class="pair-disclosure-chevron" aria-hidden="true">${iconSvg("down")}</span>`;

const DOT_ICONS: Readonly<Record<string, IconName>> = {
  done: "check",
  error: "cross",
  clock: "clock",
};

/** The status mark beside a step or page: a pulse while it runs, else an icon. */
function statusDot(
  kind: "pair-step-ic" | "pair-prog-ic",
  status: "running" | "done" | "error" | "queued" | "clock" | "idle",
): string {
  if (status === "running") return PULSE;
  const icon = DOT_ICONS[status];
  return `<span class="${kind} ${status}" aria-hidden="true">${icon ? iconSvg(icon) : ""}</span>`;
}

/** Elapsed time that the client keeps ticking. Empty for a missing date. */
function elapsedTime(
  className: string,
  startedAt: string | undefined,
  nowMs = Date.now(),
): string {
  const start = startedAt ? Date.parse(startedAt) : Number.NaN;
  if (!startedAt || Number.isNaN(start)) return "";
  return `<time class="${className}" data-started-at="${escapeHtml(startedAt)}">${escapeHtml(formatDurationMs(nowMs - start))}</time>`;
}

function relativeTime(className: string, at: string): string {
  return at
    ? `<time class="${className}" data-rel-at="${escapeHtml(at)}">${formatRelativeAge(at)}</time>`
    : "";
}

function paragraph(className: string, text: string | undefined): string {
  return text ? `<p class="${className}">${escapeHtml(text)}</p>` : "";
}

export function countLabel(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

const MAX_ACTIVITY_ROWS = 20;
const MAX_LOG_ROWS = 8;

export interface AgreedCardInput {
  readonly task?: PairAgreedTask;
  readonly items: readonly PairAgreedItem[];
}

export interface WorkCardLive {
  readonly statusKind: WorkCardStatusKind;
  readonly liveText?: string;
  readonly liveStartedAt?: string;
  readonly liveRun?: LiveRun;
}

export interface ProposalCardInput {
  readonly proposal: PairProposal;
  readonly tab: WorkTabId;
  readonly hidden: boolean;
  readonly live: WorkCardLive;
}

function renderTaskCard(task: PairAgreedTask): string {
  return `<section class="pk-card pair-card pair-task-card" data-card="1">
  <div class="pair-card-eyebrow">${escapeHtml(task.eyebrow ?? "Current task")}</div>
  <h2 class="pair-card-title">${escapeHtml(task.title)}</h2>
  ${paragraph("pair-task-summary", task.summary)}
</section>`;
}

function agreedItemKey(item: PairAgreedItem): string {
  if (item.id) return item.id;
  return item.title
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
}

function renderAgreedItem(item: PairAgreedItem): string {
  const id = item.id ? escapeHtml(item.id) : "";
  const key = escapeHtml(agreedItemKey(item));
  const idAttrs = id ? ` id="agreed-${id}" data-agreed-id="${id}"` : "";
  const keyAttr = key ? ` data-key="${key}"` : "";
  const badge = item.badge
    ? `<span class="pk-sig">${escapeHtml(item.badge)}</span>`
    : "";
  const label = item.sourceLabel
    ? `<span class="pair-source-label">${escapeHtml(item.sourceLabel)}</span>`
    : "";
  const quote = item.sourceQuote
    ? `<q class="pair-source-quote">${escapeHtml(item.sourceQuote)}</q>`
    : "";
  const source =
    label || quote
      ? `<div class="pair-agreed-source">${label}${quote}</div>`
      : "";
  return `<li class="pair-agreed-item"${idAttrs}${keyAttr}>
  <div class="pair-agreed-head"><span class="pair-agreed-title">${escapeHtml(item.title)}</span>${badge}</div>
  ${paragraph("pair-agreed-detail", item.detail)}
  ${source}
</li>`;
}

export function renderAgreedCard({ task, items }: AgreedCardInput): string {
  const empty = '<p class="pair-empty-state">No alignments recorded yet.</p>';
  if (!task && items.length === 0) return empty;
  const list =
    items.length > 0
      ? `<section class="pk-card pair-card pair-agreed-list" data-card="1"><ul class="pair-agreed-rows">${items.map(renderAgreedItem).join("\n")}</ul></section>`
      : empty;
  return `<div class="pk-stack">${task ? renderTaskCard(task) : ""}\n${list}</div>`;
}

function renderStepList(
  steps: readonly PairWorkStep[],
  isRunning = false,
): string {
  if (steps.length === 0) return "";
  const rows = steps.map(({ id, label, status }, index) => {
    const visual = status === "running" && !isRunning ? "clock" : status;
    return `<li class="pair-step-row" data-key="${escapeHtml(id ?? `step-${index + 1}`)}" data-status="${visual}">${statusDot("pair-step-ic", visual)}<span class="pair-step-label">${escapeHtml(label)}</span></li>`;
  });
  return `<ul class="pair-step-list">${rows.join("\n")}</ul>`;
}

function renderImages(images: readonly PairProposalImage[]): string {
  if (images.length === 0) return "";
  const items = images.map(
    ({ url, name }) =>
      `<figure class="pair-prop-img-link"><img src="${escapeHtml(url)}" alt="${escapeHtml(name)}" data-pair-zoom="1" loading="lazy" /></figure>`,
  );
  return `<div class="pair-prop-images">${items.join("")}</div>`;
}

function renderStatusBadge(status: WorkCardStatusKind): string {
  const pulse = status === "running" ? PULSE : "";
  return `<span class="${resolveWorkCardBadgeClass(status)}" data-work-badge="1" data-work-status="${status}">${pulse}${WORK_CARD_STATUS_LABELS[status]}</span>`;
}

function renderLiveStrip(live: WorkCardLive): string {
  if (live.statusKind !== "running" && live.statusKind !== "error") return "";
  const text = live.liveText?.trim();
  const textEl = text
    ? `<p class="pair-work-live-text" data-work-live-text="1">${escapeHtml(text)}</p>`
    : "";
  const elapsed =
    live.statusKind === "running"
      ? elapsedTime("pair-work-live-elapsed", live.liveStartedAt)
      : "";
  const errorCls = live.statusKind === "error" ? " is-error" : "";
  return textEl || elapsed
    ? `<div class="pair-work-live${errorCls}" data-work-live="1">${textEl}${elapsed}</div>`
    : "";
}

function resolveActivityStepVisual(
  status: "running" | "done" | "error" | undefined,
  runActive: boolean,
): "running" | "done" | "error" | "clock" {
  const resolved = status ?? "done";
  return resolved === "running" && !runActive ? "clock" : resolved;
}

function resolveActivitySummaryIcon(
  live: WorkCardLive,
  isError: boolean,
  latestVisual: "running" | "done" | "error" | "clock",
): string {
  if (live.statusKind === "running") return PULSE;
  if (isError) return statusDot("pair-step-ic", "error");
  return statusDot("pair-step-ic", latestVisual);
}

function renderActivityElapsedPart(live: WorkCardLive): string {
  if (live.statusKind !== "running") return "";
  const elapsed = elapsedTime("pair-work-live-elapsed", live.liveStartedAt);
  return elapsed
    ? `<span class="pair-meta-sep" aria-hidden="true">·</span>${elapsed}`
    : "";
}

function renderActivityRow(
  step: LiveRun["steps"][number],
  runActive: boolean,
): string {
  const { text, at, status } = step;
  const key = escapeHtml(`${at}:${text}`);
  const visual = resolveActivityStepVisual(status, runActive);
  return `<li class="pair-work-activity-row" data-key="${key}" data-status="${visual}">${statusDot("pair-step-ic", visual)}<span class="pair-work-activity-note">${escapeHtml(text)}</span>${relativeTime("pair-work-activity-time", at)}</li>`;
}

function renderActivityLog(live: WorkCardLive): string {
  const run = live.liveRun;
  if (!run || run.steps.length === 0) return "";
  const steps = run.steps.slice(-MAX_ACTIVITY_ROWS);
  const runActive = run.state === "running";
  const isError = live.statusKind === "error" || run.state === "error";
  const latest = steps.at(-1);
  const summaryIcon = resolveActivitySummaryIcon(
    live,
    isError,
    resolveActivityStepVisual(latest?.status, runActive),
  );
  const latestText = latest?.text.trim() || live.liveText?.trim() || "Activity";
  const countText = countLabel(steps.length, "step");
  const rows = steps.map((step) => renderActivityRow(step, runActive));
  const escapedLatest = escapeHtml(latestText);
  return `<details class="pair-work-activity${isError ? " is-error" : ""}" data-work-activity="1">
  <summary class="pair-work-activity-head">
    <span class="pair-work-activity-collapsed">
      ${summaryIcon}
      <span class="pair-work-activity-latest" data-work-live-text="1" data-latest="${escapedLatest}" aria-label="${escapedLatest}"></span>
      <span class="pair-work-activity-count" data-work-activity-count="1">${countText}</span>
      ${renderActivityElapsedPart(live)}
    </span>
    <span class="pair-work-activity-expanded">Activity · ${countText}</span>
    ${CHEVRON}
  </summary>
  <ul class="pair-work-activity-log">${rows.join("\n")}</ul>
</details>`;
}

function resolvePrimaryAction(
  recommend: PairProposal["recommend"],
): ProposalPrimaryAction {
  if (recommend === "sub-session") return "sub";
  return recommend === "new-agent" ? "agent" : "here";
}

function renderProposalFooter(proposal: PairProposal): string {
  const { planItFirst, savedDraft } = proposal;
  const primary = resolvePrimaryAction(proposal.recommend);
  const [startLabel, planLabel] = PROPOSAL_PRIMARY_LABELS[primary];
  const menuItems = PROPOSAL_MENU_OPTIONS.map((option) => {
    const title = planItFirst ? option.planTitle : option.title;
    const description = planItFirst
      ? option.planDescription
      : option.description;
    return `<button type="button" class="pair-pop-row" role="menuitemradio" aria-checked="${option.action === primary}" data-proposal-action="${option.action}"><span class="pair-prop-menu-check" aria-hidden="true">${iconSvg("check")}</span><span class="pair-grow"><span class="pair-t">${title}</span><span class="pair-s">${description}</span></span></button>`;
  });
  const secondary = savedDraft
    ? '<button type="button" class="pk-btn" data-variant="outline" data-proposal-delete="1">Delete</button>'
    : '<button type="button" class="pk-btn" data-variant="outline" data-proposal-action="decline">Decline</button>';
  return `<div class="pair-prop-foot">
  <label class="pair-check">
    <input type="checkbox" data-proposal-plan-first${planItFirst ? " checked" : ""} />
    <span class="pair-check-box" aria-hidden="true"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.2 6.3 4.8 8.9 9.8 3.3"/></svg></span>
    <span class="pair-check-label">Plan first</span>
  </label>
  <div class="pair-prop-actions">
    ${secondary}
    <div class="pair-prop-split">
      <button type="button" class="pk-btn primary pair-prop-split-main" data-proposal-action="${primary}">${planItFirst ? planLabel : startLabel}</button>
      <button type="button" class="pk-btn primary pair-prop-split-caret" data-proposal-menu-toggle="1" aria-haspopup="menu" aria-expanded="false" aria-label="Other ways to start">${iconSvg("down")}</button>
      <div class="pair-pop pair-prop-menu" role="menu" hidden>${menuItems.join("")}</div>
    </div>
  </div>
</div>`;
}

const DECLINED_ACTIONS = `<span class="pair-declined-actions">
      <span class="pair-declined-pill">Declined</span>
      <button type="button" class="pk-btn pair-btn-ghost" data-variant="ghost" data-proposal-action="undo">Undo</button>
    </span>`;

function resolveCardParts(input: ProposalCardInput): {
  readonly className: string;
  readonly aside: string;
  readonly body: readonly string[];
} {
  const { proposal, live } = input;
  const delivers = paragraph("pair-card-sub", proposal.delivers);
  const images = renderImages(proposal.images);
  const steps = renderStepList(proposal.steps, live.statusKind === "running");
  if (proposal.state === "declined") {
    return {
      className: "pair-proposal-card is-declined",
      aside: DECLINED_ACTIONS,
      body: [],
    };
  }
  if (proposal.state === "open") {
    return {
      className: "pair-proposal-card",
      aside: proposal.savedDraft
        ? '<span class="pair-status-pill pair-draft-pill">Draft</span>'
        : "",
      body: [delivers, images, steps, renderProposalFooter(proposal)],
    };
  }
  const resultText =
    proposal.state === "done" && proposal.result?.trim()
      ? `<p class="pair-card-sub pair-proposal-result" data-proposal-result="1">${escapeHtml(proposal.result.trim())}</p>`
      : "";
  const hasActivitySteps = (live.liveRun?.steps.length ?? 0) > 0;
  return {
    className: "pair-work-card",
    aside: renderStatusBadge(live.statusKind),
    body: [
      resultText,
      delivers,
      hasActivitySteps ? "" : renderLiveStrip(live),
      renderActivityLog(live),
      images,
      steps,
    ],
  };
}

/** One work item. Every state shares this shell, so a card morphs in place. */
export function renderProposalCard(input: ProposalCardInput): string {
  const { proposal, tab, hidden } = input;
  const { className, aside, body } = resolveCardParts(input);
  const id = escapeHtml(proposal.id);
  const draftAttr = proposal.savedDraft ? ' data-saved-draft="1"' : "";
  return `<section id="proposal-${id}" class="pair-card ${className}" data-proposal="${id}" data-proposal-state="${proposal.state}" data-work-tab="${tab}" data-pair-tab-id="${tab}"${draftAttr}${hidden ? " hidden" : ""}>
  <div class="pair-card-head">
    <h2 class="pair-card-title">${escapeHtml(proposal.title)}</h2>
    ${aside}
  </div>
  ${body.join("\n  ")}
</section>`;
}

export interface RoundProgressItem {
  readonly id: string;
  readonly title: string;
  readonly state: "done" | "now" | "queued" | "error";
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
  readonly activityItems?: readonly RoundProgressItem[];
  readonly threadItems?: readonly RoundProgressItem[];
  readonly hasActiveRuns?: boolean;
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
  const label = {
    done: "Done",
    queued: "Queued",
    now: "Building",
    error: "Error",
  }[item.state];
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
  const note = state === "now" || state === "error" ? item.note?.trim() : "";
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

type ProgressHeadState = "running" | "error" | "queued" | "done";

function resolveProgressHeadState(
  items: readonly RoundProgressItem[],
  hasActiveRuns = false,
): ProgressHeadState {
  if (hasActiveRuns || items.some((item) => item.state === "now")) {
    return "running";
  }
  if (items.some((item) => item.state === "error")) return "error";
  return items.some((item) => item.state === "queued") ? "queued" : "done";
}

function renderProgressMeta(options: {
  readonly itemCount: number;
  readonly headState: ProgressHeadState;
  readonly startedAt: string | undefined;
  readonly nowMs: number;
}): string {
  const { itemCount, headState, startedAt, nowMs } = options;
  const count =
    itemCount > 1
      ? `<span class="pair-round-progress-count">${itemCount} items</span>`
      : "";
  const elapsed =
    headState === "running" && itemCount !== 1
      ? elapsedTime("pair-round-elapsed", startedAt, nowMs)
      : "";
  if (count && elapsed) {
    return `${count}\n    <span class="pair-round-meta-sep" aria-hidden="true">·</span>\n    ${elapsed}`;
  }
  return `${count}${elapsed}`;
}

function renderProgressDivider(label: string, show: boolean): string {
  return show
    ? `<div class="pair-prog-divider"><span>${label}</span></div>`
    : "";
}

export function renderRoundProgressCard(input: RoundProgressCardInput): string {
  const {
    items,
    roundNumber,
    nowMs = Date.now(),
    activityItems = [],
    threadItems = [],
    hasActiveRuns = false,
  } = input;
  const all = [...items, ...activityItems, ...threadItems];
  const headState = resolveProgressHeadState(all, hasActiveRuns);
  const activityDivider = renderProgressDivider(
    "Active runs",
    items.length > 0 && activityItems.length > 0,
  );
  const threadDivider = renderProgressDivider(
    "Threads",
    (items.length > 0 || activityItems.length > 0) && threadItems.length > 0,
  );
  const idAttr =
    roundNumber === undefined ? "" : ` id="round-progress-r${roundNumber}"`;
  const openAttr = headState === "done" ? "" : " open";
  return `<details${idAttr} class="pair-card pair-round-progress" data-round-progress="active" data-key="active"${openAttr}>
  <summary class="pair-round-progress-head">
    ${statusDot("pair-prog-ic", headState)}
    <span class="pair-round-progress-title">${escapeHtml(resolveProgressTitle(input))}</span>
    ${renderProgressMeta({ itemCount: all.length, headState, startedAt: input.startedAt, nowMs })}
    ${CHEVRON}
  </summary>
  ${renderRows(items, nowMs)}${activityDivider}${renderRows(activityItems, nowMs, " pair-prog-runs")}${threadDivider}${renderRows(threadItems, nowMs, " pair-prog-threads")}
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
