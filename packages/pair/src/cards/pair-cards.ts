import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import { PAIR_CARDS_CSS } from "../client-assets.ts";
import type {
  PairAgreedItem,
  PairAgreedTask,
  PairProposalImage,
  PairProposalOrigin,
  PairProposalRecommend,
  PairProposalState,
  PairWorkStep,
  PairWorkStepStatus,
} from "../session-types.ts";
import { formatDurationMs, formatRelativeAge } from "../shared/time-format.ts";
import {
  PROPOSAL_MENU_OPTIONS,
  PROPOSAL_PRIMARY_LABELS,
  WORK_CARD_STATUS_LABELS,
  resolveWorkCardBadgeClass,
  type ProposalPrimaryAction,
  type WorkCardStatusKind,
} from "../shared/work-copy.ts";

export { PAIR_CARDS_CSS, formatDurationMs, formatRelativeAge };

export interface AgreedCardInput {
  readonly task?: PairAgreedTask;
  readonly items: readonly PairAgreedItem[];
}

export interface WorkCardLiveStep {
  readonly text: string;
  readonly at: string;
  readonly status?: "running" | "done" | "error";
}

export interface WorkCardLiveRun {
  readonly runId: string;
  readonly state: "running" | "done" | "error";
  readonly label?: string;
  readonly startedAt?: string;
  readonly updatedAt?: string;
  readonly steps: readonly WorkCardLiveStep[];
}

interface WorkCardInput {
  readonly title: string;
  readonly subtitle?: string;
  readonly images?: readonly PairProposalImage[];
  readonly statusKind: WorkCardStatusKind;
  readonly liveText?: string;
  readonly liveStartedAt?: string;
  readonly liveRun?: WorkCardLiveRun;
  readonly steps: readonly PairWorkStep[];
  readonly nowMs?: number;
}

export interface ProposalCardInput {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly steps: readonly (string | PairWorkStep)[];
  readonly state?: PairProposalState;
  readonly recommend?: PairProposalRecommend;
  readonly planItFirst?: boolean;
  readonly showPlanItFirst?: boolean;
  readonly origin?: PairProposalOrigin;
  readonly savedDraft?: boolean;
  readonly images?: readonly PairProposalImage[];
  readonly startedWords?: string;
  readonly workTab?: "running" | "proposed" | "done";
  readonly hidden?: boolean;
  readonly statusKind?: WorkCardStatusKind;
  readonly liveText?: string;
  readonly liveStartedAt?: string;
  readonly liveRun?: WorkCardLiveRun;
  readonly sessionPhase?: string;
}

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

export interface RoundTimingPageItem {
  readonly id: string;
  readonly title: string;
  readonly startedAt?: string;
  readonly publishedAt?: string;
}

export interface RoundTimingSummaryInput {
  readonly roundNumber: number;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly pages: readonly RoundTimingPageItem[];
}

function renderRoundStateIcon(state: RoundProgressItem["state"]): string {
  if (state === "done") {
    return '<span class="pair-prog-ic done" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></span>';
  }
  if (state === "now") {
    return '<span class="pk-pulse" aria-hidden="true"></span>';
  }
  return '<span class="pair-prog-ic queued" aria-hidden="true"></span>';
}

function renderStepDot(status: PairWorkStepStatus): string {
  if (status === "done") {
    return '<span class="pair-step-ic done" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></span>';
  }
  if (status === "running") {
    return '<span class="pk-pulse" aria-hidden="true"></span>';
  }
  return '<span class="pair-step-ic queued" aria-hidden="true"></span>';
}

function renderTaskCard(task: PairAgreedTask): string {
  const eyebrow = escapeHtml(task.eyebrow ?? "Current task");
  const title = escapeHtml(task.title);
  const summary = task.summary
    ? `<p class="pair-task-summary">${escapeHtml(task.summary)}</p>`
    : "";
  return `<section class="pk-card pair-card pair-task-card" data-card="1">
  <div class="pair-card-eyebrow">${eyebrow}</div>
  <h2 class="pair-card-title">${title}</h2>
  ${summary}
</section>`;
}

function renderAgreedItemRow(item: PairAgreedItem): string {
  const badge = item.badge
    ? `<span class="pk-sig">${escapeHtml(item.badge)}</span>`
    : "";
  const detail = item.detail
    ? `<p class="pair-agreed-detail">${escapeHtml(item.detail)}</p>`
    : "";
  const hasSource = Boolean(item.sourceLabel || item.sourceQuote);
  const sourceLabel = item.sourceLabel
    ? `<span class="pair-source-label">${escapeHtml(item.sourceLabel)}</span>`
    : "";
  const sourceQuote = item.sourceQuote
    ? `<q class="pair-source-quote">${escapeHtml(item.sourceQuote)}</q>`
    : "";
  const source = hasSource
    ? `<div class="pair-agreed-source">${sourceLabel}${sourceQuote}</div>`
    : "";
  const domIdAttr = item.id ? ` id="agreed-${escapeHtml(item.id)}"` : "";
  const idAttr = item.id ? ` data-agreed-id="${escapeHtml(item.id)}"` : "";
  return `<li class="pair-agreed-item"${domIdAttr}${idAttr}>
  <div class="pair-agreed-head"><span class="pair-agreed-title">${escapeHtml(item.title)}</span>${badge}</div>
  ${detail}
  ${source}
</li>`;
}

export function renderAgreedCard(input: AgreedCardInput): string {
  const hasTask = input.task !== undefined;
  const hasItems = input.items.length > 0;
  if (!hasTask && !hasItems) {
    return '<p class="pair-empty-state">No alignments recorded yet.</p>';
  }
  const blocks: string[] = [];
  if (input.task) {
    blocks.push(renderTaskCard(input.task));
  }
  if (hasItems) {
    const rows = input.items.map(renderAgreedItemRow).join("\n");
    blocks.push(
      `<section class="pk-card pair-card pair-agreed-list" data-card="1"><ul class="pair-agreed-rows">${rows}</ul></section>`,
    );
  } else {
    blocks.push('<p class="pair-empty-state">No alignments recorded yet.</p>');
  }
  return `<div class="pk-stack">${blocks.join("\n")}</div>`;
}

function renderWorkStepList(steps: readonly PairWorkStep[]): string {
  if (steps.length === 0) return "";
  const rows = steps
    .map((step, index) => {
      const key = escapeHtml(step.id ?? `step-${index + 1}`);
      return `<li class="pair-step-row" data-step-key="${key}" data-status="${escapeHtml(step.status)}">${renderStepDot(step.status)}<span class="pair-step-label">${escapeHtml(step.label)}</span></li>`;
    })
    .join("\n");
  return `<ul class="pair-step-list">${rows}</ul>`;
}

function renderProposalImages(
  images: readonly PairProposalImage[] | undefined,
): string {
  if (!images || images.length === 0) return "";
  const items = images
    .map((img) => {
      const safeUrl = escapeHtml(img.url);
      const safeName = escapeHtml(img.name);
      return `<figure class="pair-prop-img-link"><img src="${safeUrl}" alt="${safeName}" data-pair-zoom="1" loading="lazy" /></figure>`;
    })
    .join("");
  return `<div class="pair-prop-images">${items}</div>`;
}

function renderWorkCardBadge(statusKind: WorkCardStatusKind): string {
  const cls = resolveWorkCardBadgeClass(statusKind);
  const label = escapeHtml(WORK_CARD_STATUS_LABELS[statusKind]);
  const pulse =
    statusKind === "running"
      ? '<span class="pk-pulse" aria-hidden="true"></span>'
      : "";
  return `<span class="${cls}" data-work-badge="1" data-work-status="${statusKind}">${pulse}${label}</span>`;
}

function renderActivityStepDot(status: "running" | "done" | "error"): string {
  if (status === "running") {
    return '<span class="pk-pulse" aria-hidden="true"></span>';
  }
  if (status === "error") {
    return '<span class="pair-step-ic error" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg></span>';
  }
  return renderStepDot("done");
}

function renderWorkLiveStrip(options: {
  readonly statusKind: WorkCardStatusKind;
  readonly liveText?: string;
  readonly startedAt?: string;
  readonly nowMs: number;
}): string {
  if (options.statusKind !== "running") return "";
  const text = options.liveText?.trim() ?? "";
  const startMs = options.startedAt
    ? Date.parse(options.startedAt)
    : Number.NaN;
  const elapsed =
    options.startedAt && Number.isFinite(startMs)
      ? `<time class="pair-work-live-elapsed" data-started-at="${escapeHtml(options.startedAt)}">${escapeHtml(formatDurationMs(Math.max(0, options.nowMs - startMs)))}</time>`
      : "";
  if (!text && !elapsed) return "";
  const textEl = text
    ? `<p class="pair-work-live-text" data-work-live-text="1">${escapeHtml(text)}</p>`
    : "";
  return `<div class="pair-work-live" data-work-live="1">${textEl}${elapsed}</div>`;
}

function renderWorkActivityLog(
  liveRun: WorkCardLiveRun | undefined,
  nowMs: number,
): string {
  const steps = liveRun?.steps ?? [];
  if (steps.length === 0) return "";
  const recent = steps.slice(-20);
  const noun = recent.length === 1 ? "step" : "steps";
  const rows = recent
    .map((step, index) => {
      const stepStatus = step.status ?? "done";
      const key = escapeHtml(`${index}:${step.at}:${step.text}`);
      const relTime = step.at
        ? `<time class="pair-work-activity-time" data-rel-at="${escapeHtml(step.at)}">${escapeHtml(formatRelativeAge(step.at, nowMs))}</time>`
        : "";
      return `<li class="pair-work-activity-row" data-step-key="${key}" data-status="${stepStatus}">${renderActivityStepDot(stepStatus)}<span class="pair-work-activity-note">${escapeHtml(step.text)}</span>${relTime}</li>`;
    })
    .join("\n");
  return `<details class="pair-work-activity" data-work-activity="1">
  <summary class="pair-work-activity-head">
    <span class="pair-work-activity-label">Activity</span>
    <span class="pair-work-activity-count" data-work-activity-count="1">${recent.length} ${noun}</span>
    <span class="pair-disclosure-chevron" aria-hidden="true">${CHEVRON_DOWN_SVG}</span>
  </summary>
  <ul class="pair-work-activity-log">${rows}</ul>
</details>`;
}

function renderWorkCard(input: WorkCardInput): string {
  const nowMs = input.nowMs ?? Date.now();
  const badge = renderWorkCardBadge(input.statusKind);
  const subtitle = input.subtitle
    ? `<p class="pair-card-sub">${escapeHtml(input.subtitle)}</p>`
    : "";
  const liveStrip = renderWorkLiveStrip({
    statusKind: input.statusKind,
    liveText: input.liveText,
    startedAt: input.liveStartedAt,
    nowMs,
  });
  const activityLog = renderWorkActivityLog(input.liveRun, nowMs);
  const images = renderProposalImages(input.images);
  const stepList = renderWorkStepList(input.steps);
  return `<section class="pair-card pair-work-card">
  <div class="pair-card-head">
    <h2 class="pair-card-title">${escapeHtml(input.title)}</h2>
    ${badge}
  </div>
  ${subtitle}
  ${liveStrip}
  ${activityLog}
  ${images}
  ${stepList}
</section>`;
}

function isProposalActive(
  state: PairProposalState,
): state is ProposalPrimaryAction {
  return state === "here" || state === "sub" || state === "agent";
}

const CHEVRON_DOWN_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

const CHECKBOX_MARK_SVG =
  '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.2 6.3 4.8 8.9 9.8 3.3" stroke="currentColor"/></svg>';

const MENU_CHECK_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

function resolvePrimaryProposalAction(
  recommend: PairProposalRecommend,
): ProposalPrimaryAction {
  if (recommend === "sub-session") return "sub";
  if (recommend === "new-agent") return "agent";
  return "here";
}

function resolvePrimaryProposalLabel(
  action: ProposalPrimaryAction,
  planItFirst: boolean,
): string {
  const [startLabel, planLabel] = PROPOSAL_PRIMARY_LABELS[action];
  return planItFirst ? planLabel : startLabel;
}

function renderPlanCheckbox(planItFirst: boolean): string {
  const checkedAttr = planItFirst ? " checked" : "";
  return `<label class="pair-check">
  <input type="checkbox" data-proposal-plan-first${checkedAttr} />
  <span class="pair-check-box" aria-hidden="true">${CHECKBOX_MARK_SVG}</span>
  <span class="pair-check-label">Plan first</span>
</label>`;
}

function renderProposalFooter(options: {
  readonly showPlanItFirst: boolean;
  readonly planItFirst: boolean;
  readonly recommend: PairProposalRecommend;
  readonly savedDraft: boolean;
}): string {
  const planCheck = options.showPlanItFirst
    ? renderPlanCheckbox(options.planItFirst)
    : "";
  const primaryAction = resolvePrimaryProposalAction(options.recommend);
  const primaryLabel = resolvePrimaryProposalLabel(
    primaryAction,
    options.planItFirst,
  );
  const menuItems = PROPOSAL_MENU_OPTIONS.map((item) => {
    const isPrimary = item.action === primaryAction;
    const title = options.planItFirst ? item.planTitle : item.title;
    const description = options.planItFirst
      ? item.planDescription
      : item.description;
    return `<button type="button" class="pair-pop-row" role="menuitemradio" aria-checked="${String(isPrimary)}" data-proposal-action="${item.action}"><span class="pair-prop-menu-check" aria-hidden="true">${MENU_CHECK_SVG}</span><span class="pair-grow"><span class="pair-t">${title}</span><span class="pair-s">${description}</span></span></button>`;
  }).join("");
  const secondaryBtn = options.savedDraft
    ? '<button type="button" class="pk-btn" data-variant="outline" data-proposal-delete="1">Delete</button>'
    : '<button type="button" class="pk-btn" data-variant="outline" data-proposal-action="decline">Decline</button>';
  return `<div class="pair-prop-foot">
  ${planCheck}
  <div class="pair-prop-actions">
    ${secondaryBtn}
    <div class="pair-prop-split">
      <button type="button" class="pk-btn primary pair-prop-split-main" data-proposal-action="${primaryAction}">${primaryLabel}</button>
      <button type="button" class="pk-btn primary pair-prop-split-caret" data-proposal-menu-toggle="1" aria-haspopup="menu" aria-expanded="false" aria-label="Other ways to start">${CHEVRON_DOWN_SVG}</button>
      <div class="pair-pop pair-prop-menu" role="menu" hidden>${menuItems}</div>
    </div>
  </div>
</div>`;
}

function buildWorkTabAttrs(input: ProposalCardInput): string {
  const tabAttr = input.workTab
    ? ` data-work-tab="${input.workTab}" data-pair-tab-id="${input.workTab}"`
    : "";
  const hiddenAttr = input.hidden ? " hidden" : "";
  return `${tabAttr}${hiddenAttr}`;
}

function resolveFallbackActiveStatus(
  state: ProposalPrimaryAction,
): WorkCardStatusKind {
  if (state === "sub") return "sub";
  if (state === "agent") return "agent";
  return "idle";
}

function renderDeclinedProposalCard(
  input: ProposalCardInput,
  tabAttrs: string,
): string {
  return `<section id="proposal-${escapeHtml(input.id)}" class="pair-card pair-proposal-card is-declined" data-proposal="${escapeHtml(input.id)}" data-proposal-state="declined"${tabAttrs}>
  <div class="pair-card-head">
    <h2 class="pair-card-title">${escapeHtml(input.title)}</h2>
    <span class="pair-declined-actions">
      <span class="pair-declined-pill">Declined</span>
      <button type="button" class="pk-btn pair-btn-ghost" data-variant="ghost" data-proposal-action="undo">Undo</button>
    </span>
  </div>
</section>`;
}

function renderOpenProposalCard(
  input: ProposalCardInput,
  steps: readonly PairWorkStep[],
  tabAttrs: string,
): string {
  const savedDraft = input.savedDraft === true;
  const draftAttr = savedDraft ? ' data-saved-draft="1"' : "";
  const draftCls = savedDraft ? " is-draft" : "";
  const draftNote = savedDraft ? '<p class="pair-prop-origin">Draft</p>' : "";
  const subtitle = input.subtitle
    ? `<p class="pair-card-sub">${escapeHtml(input.subtitle)}</p>`
    : "";
  const images = renderProposalImages(input.images);
  const stepList = renderWorkStepList(steps);
  const footer = renderProposalFooter({
    showPlanItFirst: input.showPlanItFirst !== false,
    planItFirst: input.planItFirst === true,
    recommend: input.recommend ?? "here",
    savedDraft,
  });
  return `<section id="proposal-${escapeHtml(input.id)}" class="pair-card pair-proposal-card${draftCls}" data-proposal="${escapeHtml(input.id)}" data-proposal-state="open"${draftAttr}${tabAttrs}>
  <div class="pair-card-head">
    <h2 class="pair-card-title">${escapeHtml(input.title)}</h2>
  </div>
  ${draftNote}
  ${subtitle}
  ${images}
  ${stepList}
  ${footer}
</section>`;
}

export function renderProposalCard(input: ProposalCardInput): string {
  const state = input.state ?? "open";
  const steps: PairWorkStep[] = input.steps.map((step, index) =>
    typeof step === "string"
      ? { id: `step-${index + 1}`, label: step, status: "queued" }
      : step,
  );
  const tabAttrs = buildWorkTabAttrs(input);

  if (state === "done") {
    const workMarkup = renderWorkCard({
      title: input.title,
      subtitle: input.subtitle,
      images: input.images,
      statusKind: "done",
      steps,
    });
    return `<div id="proposal-${escapeHtml(input.id)}" data-proposal="${escapeHtml(input.id)}" data-proposal-state="done"${tabAttrs}>${workMarkup}</div>`;
  }
  if (isProposalActive(state)) {
    const workMarkup = renderWorkCard({
      title: input.title,
      subtitle: input.subtitle,
      images: input.images,
      statusKind: input.statusKind ?? resolveFallbackActiveStatus(state),
      liveText: input.liveText,
      liveStartedAt: input.liveStartedAt,
      liveRun: input.liveRun,
      steps,
    });
    const planAttr = ` data-plan-first="${input.planItFirst ? "1" : "0"}"`;
    const phaseAttr = input.sessionPhase
      ? ` data-session-phase="${escapeHtml(input.sessionPhase)}"`
      : "";
    return `<div id="proposal-${escapeHtml(input.id)}" data-proposal="${escapeHtml(input.id)}" data-proposal-state="${escapeHtml(state)}"${tabAttrs}${planAttr}${phaseAttr}>${workMarkup}</div>`;
  }
  if (state === "declined") {
    return renderDeclinedProposalCard(input, tabAttrs);
  }
  return renderOpenProposalCard(input, steps, tabAttrs);
}

function renderRoundProgressMeta(
  item: RoundProgressItem,
  nowMs: number,
): string {
  if (item.state === "done") {
    return '<span class="pair-prog-meta">Done</span>';
  }
  if (item.state === "queued") {
    return '<span class="pair-prog-meta">Queued</span>';
  }
  const activeStart = item.startedAt ?? item.updatedAt;
  if (activeStart) {
    const startMs = Date.parse(activeStart);
    const label = Number.isNaN(startMs)
      ? "Building"
      : formatDurationMs(Math.max(0, nowMs - startMs));
    return `<time class="pair-prog-meta" data-started-at="${escapeHtml(activeStart)}">${escapeHtml(label)}</time>`;
  }
  return '<span class="pair-prog-meta">Building</span>';
}

function isSafeHref(href: string): boolean {
  const trimmed = href.trim();
  if (trimmed.startsWith("//")) return false;
  return trimmed.startsWith("/") || /^https?:\/\//i.test(trimmed);
}

function renderRoundProgressRow(
  item: RoundProgressItem,
  nowMs: number,
): string {
  const icon = renderRoundStateIcon(item.state);
  const safeHref = item.href && isSafeHref(item.href) ? item.href.trim() : null;
  const titleEl =
    safeHref && item.state !== "queued"
      ? `<a class="pair-prog-title pair-prog-link" href="${escapeHtml(safeHref)}">${escapeHtml(item.title)}</a>`
      : `<span class="pair-prog-title">${escapeHtml(item.title)}</span>`;
  const meta = renderRoundProgressMeta(item, nowMs);
  const note = item.state === "now" ? item.note?.trim() : "";
  const noteEl = note
    ? `<p class="pair-prog-note">${escapeHtml(note)}</p>`
    : "";
  return `<li class="pair-prog-row" data-page-id="${escapeHtml(item.id)}" data-state="${item.state}">
  ${icon}${titleEl}${meta}${noteEl}
</li>`;
}

function resolveRoundProgressTitle(input: RoundProgressCardInput): string {
  if (input.title) return input.title;
  if (input.roundNumber !== undefined) {
    return `Building Round ${input.roundNumber}`;
  }
  return "Building round";
}

function renderThreadProgressSection(
  threadItems: readonly RoundProgressItem[],
  hasPrimaryItems: boolean,
  nowMs: number,
): string {
  if (threadItems.length === 0) return "";
  const rows = threadItems
    .map((item) => renderRoundProgressRow(item, nowMs))
    .join("\n");
  const divider = hasPrimaryItems
    ? '<div class="pair-prog-divider"><span>Threads</span></div>'
    : "";
  return `${divider}<ul class="pair-prog-list pair-prog-threads">${rows}</ul>`;
}

export function renderIdleWorkProgressCard(input?: {
  readonly recentItems?: readonly RoundProgressItem[];
  readonly nowMs?: number;
}): string {
  const recent = input?.recentItems ?? [];
  const nowMs = input?.nowMs ?? Date.now();
  const dot = '<span class="pair-prog-ic idle" aria-hidden="true"></span>';
  if (recent.length === 0) {
    return `<div class="pair-card pair-round-progress is-idle" data-round-progress="idle">
  <div class="pair-round-progress-head is-idle">
    ${dot}
    <span class="pair-round-progress-title is-idle">No agents currently working</span>
  </div>
</div>`;
  }
  const countMeta = `<span class="pair-round-progress-count">${recent.length} recent</span>`;
  const rows = recent
    .map((item) => renderRoundProgressRow(item, nowMs))
    .join("\n");
  return `<details class="pair-card pair-round-progress is-idle" data-round-progress="idle">
  <summary class="pair-round-progress-head">
    ${dot}
    <span class="pair-round-progress-title is-idle">No agents currently working</span>
    ${countMeta}
    <span class="pair-disclosure-chevron" aria-hidden="true">${CHEVRON_DOWN_SVG}</span>
  </summary>
  <ul class="pair-prog-list">${rows}</ul>
</details>`;
}

function formatElapsedTag(
  startedAt: string | undefined,
  nowMs: number,
): string {
  if (!startedAt) return "";
  const startedMs = Date.parse(startedAt);
  if (!Number.isFinite(startedMs)) return "";
  return `<time class="pair-round-elapsed" data-started-at="${escapeHtml(startedAt)}">${escapeHtml(formatDurationMs(Math.max(0, nowMs - startedMs)))}</time>`;
}

export function renderRoundProgressCard(input: RoundProgressCardInput): string {
  const nowMs = input.nowMs ?? Date.now();
  const title = resolveRoundProgressTitle(input);
  const threadItems = input.threadItems ?? [];
  const allItems = [...input.items, ...threadItems];
  const elapsedTag = formatElapsedTag(input.startedAt, nowMs);
  const hasRunning = allItems.some((item) => item.state === "now");
  const statusIcon = hasRunning
    ? '<span class="pk-pulse" aria-hidden="true"></span>'
    : '<span class="pair-prog-ic done" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></span>';
  const countMeta =
    allItems.length > 1
      ? `<span class="pair-round-progress-count">${allItems.length} items</span>`
      : "";
  const primaryList =
    input.items.length > 0
      ? `<ul class="pair-prog-list">${input.items.map((item) => renderRoundProgressRow(item, nowMs)).join("\n")}</ul>`
      : "";
  const threadSection = renderThreadProgressSection(
    threadItems,
    input.items.length > 0,
    nowMs,
  );

  const idAttr =
    input.roundNumber === undefined
      ? ""
      : ` id="round-progress-r${input.roundNumber}"`;

  return `<details${idAttr} class="pair-card pair-round-progress" data-round-progress="active"${hasRunning ? " open" : ""}>
  <summary class="pair-round-progress-head">
    ${statusIcon}
    <span class="pair-round-progress-title">${escapeHtml(title)}</span>
    ${countMeta}
    ${elapsedTag}
    <span class="pair-disclosure-chevron" aria-hidden="true">${CHEVRON_DOWN_SVG}</span>
  </summary>
  ${primaryList}${threadSection}
</details>`;
}

function formatPageBuildDuration(page: RoundTimingPageItem): string {
  if (!page.startedAt || !page.publishedAt) return "published";
  const start = Date.parse(page.startedAt);
  const end = Date.parse(page.publishedAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) {
    return "published";
  }
  return formatDurationMs(end - start);
}

export interface InProgressPageCardInput {
  readonly id?: string;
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

export function renderInProgressPageCard(
  page: InProgressPageCardInput,
): string {
  const nowMs = Date.now();
  const isStarted = page.status === "started";
  const note =
    page.progressNote ??
    (isStarted
      ? "The agent is writing this page now."
      : "This page is queued for the current round.");
  const indicator = isStarted
    ? '<span class="pk-pulse" aria-hidden="true"></span>'
    : '<span class="pair-step-ic clock" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></span>';
  const startedAt = page.startedAt ?? (isStarted ? page.updatedAt : undefined);
  const elapsed = startedAt
    ? `<time class="pair-loading-elapsed" data-started-at="${escapeHtml(startedAt)}">${escapeHtml(formatDurationMs(Math.max(0, nowMs - Date.parse(startedAt))))}</time>`
    : '<span class="pair-loading-state">Queued</span>';
  const recentLog = (page.progressLog ?? []).slice(-8);
  const logMarkup =
    recentLog.length > 0
      ? `<ul class="pair-loading-log">${recentLog
          .map(
            (entry) =>
              `<li class="pair-loading-log-row"><time class="pair-loading-log-time" data-rel-at="${escapeHtml(entry.at)}">${escapeHtml(formatRelativeAge(entry.at, nowMs))}</time><span class="pair-loading-log-note">${escapeHtml(entry.note)}</span></li>`,
          )
          .join("")}</ul>`
      : "";
  const pageIdAttr = page.id ? ` data-page-id="${escapeHtml(page.id)}"` : "";
  return `<section class="pair-loading-card"${pageIdAttr} data-page-status="${escapeHtml(page.status)}">
  <div class="pair-loading-head">
    ${indicator}
    <h2>${escapeHtml(page.title)}</h2>
    ${elapsed}
  </div>
  <p class="pair-loading-note">${escapeHtml(note)}</p>
  ${logMarkup}
</section>`;
}

export function renderRoundTimingSummary(
  input: RoundTimingSummaryInput,
): string {
  const start = Date.parse(input.startedAt);
  const end = Date.parse(input.completedAt);
  const totalLabel =
    !Number.isNaN(start) && !Number.isNaN(end) && end >= start
      ? formatDurationMs(end - start)
      : "< 1s";
  const pageCount = input.pages.length;
  const noun = pageCount === 1 ? "page" : "pages";
  const summaryText = `Round ${input.roundNumber} · ${pageCount} ${noun} built in ${totalLabel}`;
  const rows = input.pages
    .map((page) => {
      const dur = formatPageBuildDuration(page);
      return `<li class="pair-round-summary-row"><span class="pair-step-ic done" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></span><span class="pair-prog-title">${escapeHtml(page.title)}</span><span class="pair-prog-meta">${escapeHtml(dur)}</span></li>`;
    })
    .join("\n");

  return `<details id="round-timing-r${input.roundNumber}" class="pair-round-summary">
  <summary class="pair-round-summary-head">
    <span class="pair-step-ic done" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></span>
    <span class="pair-round-summary-label">${escapeHtml(summaryText)}</span>
    <span class="pair-disclosure-chevron" aria-hidden="true">${CHEVRON_DOWN_SVG}</span>
  </summary>
  <ul class="pair-round-summary-list">${rows}</ul>
</details>`;
}
