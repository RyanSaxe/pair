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

function statusDot(
  kind: "pair-step-ic" | "pair-prog-ic",
  status: "running" | "done" | "error" | "queued" | "clock" | "idle",
): string {
  if (status === "running") return PULSE;
  const icon = DOT_ICONS[status];
  return `<span class="${kind} ${status}" aria-hidden="true">${icon ? iconSvg(icon) : ""}</span>`;
}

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

export interface WorkCardLive {
  readonly statusKind: WorkCardStatusKind;
  readonly liveText?: string;
  readonly liveStartedAt?: string;
  readonly liveRun?: LiveRun;
}

function renderAgreedItem(item: PairAgreedItem): string {
  const id = item.id ? escapeHtml(item.id) : "";
  const key = escapeHtml(
    item.id ??
      item.title
        .trim()
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/g, "-")
        .replaceAll(/^-|-$/g, ""),
  );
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
  return `<li class="pair-agreed-item"${id ? ` id="agreed-${id}" data-agreed-id="${id}"` : ""}${key ? ` data-key="${key}"` : ""}>
  <div class="pair-agreed-head"><span class="pair-agreed-title">${escapeHtml(item.title)}</span>${badge}</div>
  ${paragraph("pair-agreed-detail", item.detail)}
  ${source}
</li>`;
}

export function renderAgreedCard({
  task,
  items,
}: {
  readonly task?: PairAgreedTask;
  readonly items: readonly PairAgreedItem[];
}): string {
  const empty = '<p class="pair-empty-state">No alignments recorded yet.</p>';
  if (!task && items.length === 0) return empty;
  const taskCard = task
    ? `<section class="pk-card pair-card pair-task-card" data-card="1">
  <div class="pair-card-eyebrow">${escapeHtml(task.eyebrow ?? "Current task")}</div>
  <h2 class="pair-card-title">${escapeHtml(task.title)}</h2>
  ${paragraph("pair-task-summary", task.summary)}
</section>`
    : "";
  const list =
    items.length > 0
      ? `<section class="pk-card pair-card pair-agreed-list" data-card="1"><ul class="pair-agreed-rows">${items.map(renderAgreedItem).join("\n")}</ul></section>`
      : empty;
  return `<div class="pk-stack">${taskCard}\n${list}</div>`;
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
  return `<div class="pair-prop-images">${images
    .map(
      ({ url, name }) =>
        `<figure class="pair-prop-img-link"><img src="${escapeHtml(url)}" alt="${escapeHtml(name)}" data-pair-zoom="1" loading="lazy" /></figure>`,
    )
    .join("")}</div>`;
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
  if (!textEl && !elapsed) return "";
  return `<div class="pair-work-live${live.statusKind === "error" ? " is-error" : ""}" data-work-live="1">${textEl}${elapsed}</div>`;
}

function stepVisual(
  status: "running" | "done" | "error" | undefined,
  runActive: boolean,
): "running" | "done" | "error" | "clock" {
  const resolved = status ?? "done";
  return resolved === "running" && !runActive ? "clock" : resolved;
}

function activitySummaryIcon(
  live: WorkCardLive,
  isError: boolean,
  latest: {
    readonly status?: "running" | "done" | "error";
    readonly runActive: boolean;
  },
): string {
  if (live.statusKind === "running") return PULSE;
  return statusDot(
    "pair-step-ic",
    isError ? "error" : stepVisual(latest.status, latest.runActive),
  );
}

function renderActivityElapsed(live: WorkCardLive): string {
  if (live.statusKind !== "running") return "";
  const elapsed = elapsedTime("pair-work-live-elapsed", live.liveStartedAt);
  return elapsed
    ? `<span class="pair-meta-sep" aria-hidden="true">·</span>${elapsed}`
    : "";
}

function renderActivityLog(live: WorkCardLive): string {
  const run = live.liveRun;
  if (!run || run.steps.length === 0) return "";
  const steps = run.steps.slice(-20);
  const runActive = run.state === "running";
  const isError = live.statusKind === "error" || run.state === "error";
  const latest = steps[steps.length - 1];
  const summaryIcon = activitySummaryIcon(live, isError, {
    status: latest ? latest.status : undefined,
    runActive,
  });
  const label =
    (latest ? latest.text : "").trim() || (live.liveText ?? "").trim();
  const escapedLatest = escapeHtml(label || "Activity");
  const countText = countLabel(steps.length, "step");
  const rows = steps.map(({ text, at, status }) => {
    const visual = stepVisual(status, runActive);
    return `<li class="pair-work-activity-row" data-key="${escapeHtml(`${at}:${text}`)}" data-status="${visual}">${statusDot("pair-step-ic", visual)}<span class="pair-work-activity-note">${escapeHtml(text)}</span>${relativeTime("pair-work-activity-time", at)}</li>`;
  });
  return `<details class="pair-work-activity${isError ? " is-error" : ""}" data-work-activity="1">
  <summary class="pair-work-activity-head">
    <span class="pair-work-activity-collapsed">
      ${summaryIcon}
      <span class="pair-work-activity-latest" data-work-live-text="1" data-latest="${escapedLatest}" aria-label="${escapedLatest}"></span>
      <span class="pair-work-activity-count" data-work-activity-count="1">${countText}</span>
      ${renderActivityElapsed(live)}
    </span>
    <span class="pair-work-activity-expanded">Activity · ${countText}</span>
    ${CHEVRON}
  </summary>
  <ul class="pair-work-activity-log">${rows.join("\n")}</ul>
</details>`;
}

const RECOMMEND_TO_ACTION: Readonly<Record<string, ProposalPrimaryAction>> = {
  "sub-session": "sub",
  "new-agent": "agent",
};

function renderProposalFooter(proposal: PairProposal): string {
  const { planItFirst, savedDraft } = proposal;
  const primary: ProposalPrimaryAction =
    RECOMMEND_TO_ACTION[proposal.recommend ?? ""] ?? "here";
  const [startLabel, planLabel] = PROPOSAL_PRIMARY_LABELS[primary];
  const menuItems = PROPOSAL_MENU_OPTIONS.map(
    (option) =>
      `<button type="button" class="pair-pop-row" role="menuitemradio" aria-checked="${option.action === primary}" data-proposal-action="${option.action}"><span class="pair-prop-menu-check" aria-hidden="true">${iconSvg("check")}</span><span class="pair-grow"><span class="pair-t">${planItFirst ? option.planTitle : option.title}</span><span class="pair-s">${planItFirst ? option.planDescription : option.description}</span></span></button>`,
  );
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

function renderActiveWorkParts(
  proposal: PairProposal,
  live: WorkCardLive,
  shared: readonly [string, string, string],
): {
  readonly className: string;
  readonly aside: string;
  readonly body: string;
} {
  const [delivers, images, steps] = shared;
  const trimmedResult =
    proposal.state === "done" ? proposal.result?.trim() : "";
  const resultText = trimmedResult
    ? `<p class="pair-card-sub pair-proposal-result" data-proposal-result="1">${escapeHtml(trimmedResult)}</p>`
    : "";
  const hasSteps = Boolean(live.liveRun && live.liveRun.steps.length > 0);
  const pulse = live.statusKind === "running" ? PULSE : "";
  return {
    className: "pair-work-card",
    aside: `<span class="${resolveWorkCardBadgeClass(live.statusKind)}" data-work-badge="1" data-work-status="${live.statusKind}">${pulse}${WORK_CARD_STATUS_LABELS[live.statusKind]}</span>`,
    body: [
      resultText,
      delivers,
      hasSteps ? "" : renderLiveStrip(live),
      renderActivityLog(live),
      images,
      steps,
    ].join("\n  "),
  };
}

function renderProposalCardParts(
  proposal: PairProposal,
  live: WorkCardLive,
): {
  readonly className: string;
  readonly aside: string;
  readonly body: string;
} {
  if (proposal.state === "declined") {
    return {
      className: "pair-proposal-card is-declined",
      aside: DECLINED_ACTIONS,
      body: "",
    };
  }
  const shared = [
    paragraph("pair-card-sub", proposal.delivers),
    renderImages(proposal.images),
    renderStepList(proposal.steps, live.statusKind === "running"),
  ] as const;
  if (proposal.state === "open") {
    return {
      className: "pair-proposal-card",
      aside: proposal.savedDraft
        ? '<span class="pair-status-pill pair-draft-pill">Draft</span>'
        : "",
      body: [...shared, renderProposalFooter(proposal)].join("\n  "),
    };
  }
  return renderActiveWorkParts(proposal, live, shared);
}

export function renderProposalCard(input: {
  readonly proposal: PairProposal;
  readonly tab: WorkTabId;
  readonly hidden: boolean;
  readonly live: WorkCardLive;
}): string {
  const { proposal, tab, hidden, live } = input;
  const { className, aside, body } = renderProposalCardParts(proposal, live);
  const id = escapeHtml(proposal.id);
  const draftAttr = proposal.savedDraft ? ' data-saved-draft="1"' : "";
  return `<section id="proposal-${id}" class="pair-card ${className}" data-proposal="${id}" data-proposal-state="${proposal.state}" data-work-tab="${tab}" data-pair-tab-id="${tab}"${draftAttr}${hidden ? " hidden" : ""}>
  <div class="pair-card-head">
    <h2 class="pair-card-title">${escapeHtml(proposal.title)}</h2>
    ${aside}
  </div>
  ${body}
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

const ROW_STATE_LABELS = {
  done: "Done",
  queued: "Queued",
  now: "Building",
  error: "Error",
} as const;

function renderProgressTitle(item: RoundProgressItem): string {
  const title = escapeHtml(item.title);
  const href = item.href?.trim() ?? "";
  if (item.state !== "queued" && /^(?:\/(?!\/)|https?:\/\/)/i.test(href)) {
    return `<a class="pair-prog-title pair-prog-link" href="${escapeHtml(href)}">${title}</a>`;
  }
  return `<span class="pair-prog-title">${title}</span>`;
}

function renderProgressRow(item: RoundProgressItem, nowMs: number): string {
  const id = escapeHtml(item.id);
  const elapsed =
    item.state === "now"
      ? elapsedTime("pair-prog-meta", item.startedAt ?? item.updatedAt, nowMs)
      : "";
  const meta =
    elapsed ||
    `<span class="pair-prog-meta">${ROW_STATE_LABELS[item.state]}</span>`;
  const showNote = item.state === "now" || item.state === "error";
  const note = showNote ? item.note?.trim() : "";
  return `<li class="pair-prog-row" data-page-id="${id}" data-state="${item.state}" data-key="${id}">
  ${statusDot("pair-prog-ic", item.state === "now" ? "running" : item.state)}${renderProgressTitle(item)}${meta}${paragraph("pair-prog-note", note)}
</li>`;
}

function renderRows(
  items: readonly RoundProgressItem[],
  nowMs: number,
  extraClass = "",
): string {
  if (items.length === 0) return "";
  return `<ul class="pair-prog-list${extraClass}">${items.map((item) => renderProgressRow(item, nowMs)).join("\n")}</ul>`;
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

function resolveProgressHeadState(
  all: readonly RoundProgressItem[],
  hasActiveRuns: boolean,
): "running" | "error" | "queued" | "done" {
  if (hasActiveRuns || all.some((i) => i.state === "now")) return "running";
  if (all.some((i) => i.state === "error")) return "error";
  if (all.some((i) => i.state === "queued")) return "queued";
  return "done";
}

function renderProgressMeta(options: {
  readonly total: number;
  readonly isRunning: boolean;
  readonly startedAt?: string;
  readonly nowMs: number;
}): string {
  const count =
    options.total > 1
      ? `<span class="pair-round-progress-count">${options.total} items</span>`
      : "";
  const elapsed =
    options.isRunning && options.total !== 1
      ? elapsedTime("pair-round-elapsed", options.startedAt, options.nowMs)
      : "";
  return count && elapsed
    ? `${count}\n    <span class="pair-round-meta-sep" aria-hidden="true">·</span>\n    ${elapsed}`
    : `${count}${elapsed}`;
}

function renderProgressSections(
  sections: ReadonlyArray<{
    readonly items: readonly RoundProgressItem[];
    readonly divider?: string;
    readonly extraClass?: string;
  }>,
  nowMs: number,
): string {
  let rendered = "";
  let hasPrior = false;
  for (const section of sections) {
    if (section.items.length === 0) continue;
    if (hasPrior && section.divider) {
      rendered += `<div class="pair-prog-divider"><span>${section.divider}</span></div>`;
    }
    rendered += renderRows(section.items, nowMs, section.extraClass);
    hasPrior = true;
  }
  return rendered;
}

export function renderRoundProgressCard(input: {
  readonly roundNumber?: number;
  readonly title?: string;
  readonly startedAt?: string;
  readonly items: readonly RoundProgressItem[];
  readonly activityItems?: readonly RoundProgressItem[];
  readonly threadItems?: readonly RoundProgressItem[];
  readonly hasActiveRuns?: boolean;
  readonly nowMs?: number;
}): string {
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
  const fallbackTitle =
    roundNumber === undefined
      ? "Building round"
      : `Building Round ${roundNumber}`;
  const meta = renderProgressMeta({
    total: all.length,
    isRunning: headState === "running",
    startedAt: input.startedAt,
    nowMs,
  });
  const body = renderProgressSections(
    [
      { items },
      {
        items: activityItems,
        divider: "Active runs",
        extraClass: " pair-prog-runs",
      },
      {
        items: threadItems,
        divider: "Threads",
        extraClass: " pair-prog-threads",
      },
    ],
    nowMs,
  );
  const idAttr =
    roundNumber === undefined ? "" : ` id="round-progress-r${roundNumber}"`;
  return `<details${idAttr} class="pair-card pair-round-progress" data-round-progress="active" data-key="active"${headState === "done" ? "" : " open"}>
  <summary class="pair-round-progress-head">
    ${statusDot("pair-prog-ic", headState)}
    <span class="pair-round-progress-title">${escapeHtml(input.title ?? fallbackTitle)}</span>
    ${meta}
    ${CHEVRON}
  </summary>
  ${body}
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

export function renderRoundTimingSummary(input: {
  readonly roundNumber: number;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly pages: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly startedAt?: string;
    readonly publishedAt?: string;
  }>;
}): string {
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
    .slice(-8)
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
