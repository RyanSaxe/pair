import type {
  PairAgreedItem,
  PairAgreedTask,
  PairProposalRecommend,
  PairProposalState,
  PairWorkStep,
  PairWorkStepStatus,
} from "../session-types.ts";

export interface AgreedCardInput {
  readonly task?: PairAgreedTask;
  readonly items: readonly PairAgreedItem[];
}

export interface WorkCardInput {
  readonly title: string;
  readonly subtitle?: string;
  readonly running?: boolean;
  readonly steps: readonly PairWorkStep[];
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
}

export interface LiveProgressRow {
  readonly name: string;
  readonly detail: string;
  readonly status: PairWorkStepStatus;
  readonly elapsedSeconds?: number;
}

export interface LiveProgressCardInput {
  readonly title: string;
  readonly rows: readonly LiveProgressRow[];
}

export interface RoundProgressItem {
  readonly id: string;
  readonly title: string;
  readonly state: "done" | "now" | "queued";
  readonly note?: string;
  readonly updatedAt?: string;
}

export interface RoundProgressCardInput {
  readonly title?: string;
  readonly startedAt?: string;
  readonly items: readonly RoundProgressItem[];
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

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatElapsedSeconds(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${mins}m ${rem}s`;
}

export function formatDurationMs(durationMs: number): string {
  const safeMs = Math.max(0, durationMs);
  if (safeMs < 1000) return "< 1s";
  const totalSec = Math.round(safeMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) {
    return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins === 0 ? `${hours}h` : `${hours}h ${remMins}m`;
}

export function formatRelativeAge(iso: string, nowMs = Date.now()): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  const deltaSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (deltaSec < 5) return "just now";
  if (deltaSec < 60) return `${deltaSec}s ago`;
  const mins = Math.floor(deltaSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function renderClockIcon(): string {
  return '<span class="pair-step-ic clock" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></span>';
}

function renderRoundStateIcon(state: RoundProgressItem["state"]): string {
  if (state === "done") {
    return '<span class="pair-step-ic done" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></span>';
  }
  if (state === "now") {
    return '<span class="pk-pulse" aria-hidden="true"></span>';
  }
  return renderClockIcon();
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

function normalizeProposalSteps(
  steps: readonly (string | PairWorkStep)[],
): PairWorkStep[] {
  return steps.map((step, index) => {
    if (typeof step === "string") {
      return { id: `step-${index + 1}`, label: step, status: "queued" };
    }
    return step;
  });
}

function renderTaskCard(task: PairAgreedTask): string {
  const eyebrow = escapeHtml(task.eyebrow ?? "Current task");
  const title = escapeHtml(task.title);
  const summary = task.summary
    ? `<p class="pair-task-summary">${escapeHtml(task.summary)}</p>`
    : "";
  return `<section class="pair-card pair-task-card">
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
  const idAttr = item.id ? ` data-agreed-id="${escapeHtml(item.id)}"` : "";
  return `<li class="pair-agreed-item"${idAttr}>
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
      `<section class="pair-card pair-agreed-list"><ul class="pair-agreed-rows">${rows}</ul></section>`,
    );
  } else {
    blocks.push('<p class="pair-empty-state">No alignments recorded yet.</p>');
  }
  return `<div class="pk-stack">${blocks.join("\n")}</div>`;
}

function renderWorkStepList(steps: readonly PairWorkStep[]): string {
  if (steps.length === 0) return "";
  const rows = steps
    .map(
      (step) =>
        `<li class="pair-step-row" data-status="${escapeHtml(step.status)}">${renderStepDot(step.status)}<span class="pair-step-label">${escapeHtml(step.label)}</span></li>`,
    )
    .join("\n");
  return `<ul class="pair-step-list">${rows}</ul>`;
}

export function renderWorkCard(input: WorkCardInput): string {
  const isRunning =
    input.running ?? input.steps.some((step) => step.status === "running");
  const runningBadge = isRunning
    ? '<span class="pair-running-pill"><span class="pk-pulse" aria-hidden="true"></span>Running</span>'
    : "";
  const subtitle = input.subtitle
    ? `<p class="pair-card-sub">${escapeHtml(input.subtitle)}</p>`
    : "";
  const stepList = renderWorkStepList(input.steps);
  return `<section class="pair-card pair-work-card">
  <div class="pair-card-head">
    <h2 class="pair-card-title">${escapeHtml(input.title)}</h2>
    ${runningBadge}
  </div>
  ${subtitle}
  ${stepList}
</section>`;
}

function isProposalActive(state: PairProposalState): boolean {
  return state === "here" || state === "sub" || state === "agent";
}

function renderPlanSwitch(planItFirst: boolean): string {
  const checked = String(planItFirst);
  return `<div class="pair-plan-toggle-row">
  <button type="button" class="pair-switch" role="switch" aria-checked="${checked}" data-proposal-plan-first="${checked}">
    <span class="pair-switch-track" aria-hidden="true"><span class="pair-switch-thumb"></span></span>
    <span class="pair-switch-label">Plan it first</span>
  </button>
</div>`;
}

function renderProposalActionButtons(recommend: PairProposalRecommend): string {
  const hereCls = recommend === "here" ? "pk-btn primary" : "pk-btn";
  const subCls = recommend === "sub-session" ? "pk-btn primary" : "pk-btn";
  const agentCls = recommend === "new-agent" ? "pk-btn primary" : "pk-btn";
  return `<div class="pair-prop-acts">
  <button type="button" class="${hereCls}" data-proposal-action="here">Start here</button>
  <button type="button" class="${subCls}" data-proposal-action="sub">Sub-session</button>
  <button type="button" class="${agentCls}" data-proposal-action="agent">New agent</button>
  <button type="button" class="pk-btn pair-btn-quiet" data-proposal-action="decline">Decline</button>
</div>`;
}

export function renderProposalCard(input: ProposalCardInput): string {
  const state = input.state ?? "open";
  const steps = normalizeProposalSteps(input.steps);
  if (isProposalActive(state)) {
    const workMarkup = renderWorkCard({
      title: input.title,
      subtitle: input.subtitle,
      running: true,
      steps,
    });
    return `<div data-proposal="${escapeHtml(input.id)}" data-proposal-state="${escapeHtml(state)}">${workMarkup}</div>`;
  }
  const subtitle = input.subtitle
    ? `<p class="pair-card-sub">${escapeHtml(input.subtitle)}</p>`
    : "";
  const stepList = renderWorkStepList(steps);
  if (state === "declined") {
    return `<section class="pair-card pair-proposal-card is-declined" data-proposal="${escapeHtml(input.id)}" data-proposal-state="declined">
  <div class="pair-card-head">
    <h2 class="pair-card-title">${escapeHtml(input.title)}</h2>
    <span class="pair-declined-pill">Declined</span>
  </div>
  ${subtitle}
  <div class="pair-prop-acts">
    <button type="button" class="pk-btn" data-proposal-action="undo">Undo</button>
  </div>
</section>`;
  }
  const planSwitch =
    input.showPlanItFirst === false
      ? ""
      : renderPlanSwitch(input.planItFirst === true);
  const actions = renderProposalActionButtons(input.recommend ?? "here");
  return `<section class="pair-card pair-proposal-card" data-proposal="${escapeHtml(input.id)}" data-proposal-state="open">
  <div class="pair-card-head">
    <h2 class="pair-card-title">${escapeHtml(input.title)}</h2>
  </div>
  ${subtitle}
  ${stepList}
  ${planSwitch}
  ${actions}
</section>`;
}

export function renderLiveProgressCard(input: LiveProgressCardInput): string {
  const rows = input.rows
    .map((row) => {
      const time =
        row.elapsedSeconds === undefined
          ? ""
          : `<time class="pair-progress-time">${escapeHtml(formatElapsedSeconds(row.elapsedSeconds))}</time>`;
      return `<li class="pair-progress-row" data-status="${escapeHtml(row.status)}">
  ${renderStepDot(row.status)}
  <span class="pair-progress-meta">
    <span class="pair-progress-name">${escapeHtml(row.name)}</span>
    <span class="pair-progress-detail">${escapeHtml(row.detail)}</span>
  </span>
  ${time}
</li>`;
    })
    .join("\n");
  return `<section class="pair-card pair-live-progress">
  <div class="pair-card-head">
    <h2 class="pair-card-title">${escapeHtml(input.title)}</h2>
  </div>
  <ul class="pair-progress-rows">${rows}</ul>
</section>`;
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
  if (item.updatedAt) {
    const age = formatRelativeAge(item.updatedAt, nowMs);
    return `<time class="pair-prog-meta" data-rel-at="${escapeHtml(item.updatedAt)}">${escapeHtml(age)}</time>`;
  }
  return '<span class="pair-prog-meta">Building</span>';
}

function renderRoundProgressRow(
  item: RoundProgressItem,
  nowMs: number,
): string {
  const icon = renderRoundStateIcon(item.state);
  const title = `<span class="pair-prog-title">${escapeHtml(item.title)}</span>`;
  const meta = renderRoundProgressMeta(item, nowMs);
  const note = item.note?.trim();
  if (!note) {
    return `<li class="pair-prog-li" data-page-id="${escapeHtml(item.id)}" data-state="${item.state}">
  <div class="pair-prog-row">${icon}${title}${meta}</div>
</li>`;
  }
  const noteAge = item.updatedAt
    ? ` <time class="pair-prog-note-age" data-rel-at="${escapeHtml(item.updatedAt)}">${escapeHtml(formatRelativeAge(item.updatedAt, nowMs))}</time>`
    : "";
  return `<li class="pair-prog-li" data-page-id="${escapeHtml(item.id)}" data-state="${item.state}">
  <details class="pair-prog-item">
    <summary class="pair-prog-row pair-prog-expandable">${icon}${title}${meta}</summary>
    <div class="pair-prog-note">${escapeHtml(note)}${noteAge}</div>
  </details>
</li>`;
}

export function renderRoundProgressCard(input: RoundProgressCardInput): string {
  const nowMs = input.nowMs ?? Date.now();
  const title = input.title ?? "Pages in progress";
  const doneCount = input.items.filter((item) => item.state === "done").length;
  const totalCount = input.items.length;
  const elapsedMs = input.startedAt
    ? Math.max(0, nowMs - Date.parse(input.startedAt))
    : 0;
  const elapsedTag = input.startedAt
    ? `<time class="pair-round-elapsed" data-started-at="${escapeHtml(input.startedAt)}">${escapeHtml(formatDurationMs(elapsedMs))}</time>`
    : "";
  const segments = input.items
    .map((item) => `<i class="${item.state}"></i>`)
    .join("");
  const rows = input.items
    .map((item) => renderRoundProgressRow(item, nowMs))
    .join("\n");

  return `<section class="pair-card pair-round-progress" data-round-progress="active">
  <div class="pair-card-head">
    <h2 class="pair-card-title">${escapeHtml(title)}</h2>
    ${elapsedTag}
  </div>
  <div class="pair-progress-segments" role="progressbar" aria-valuemin="0" aria-valuemax="${totalCount}" aria-valuenow="${doneCount}">${segments}</div>
  <ul class="pair-prog-list">${rows}</ul>
</section>`;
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

  return `<details class="pair-round-summary">
  <summary class="pair-round-summary-head">
    <span class="pair-step-ic done" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg></span>
    <span class="pair-round-summary-label">${escapeHtml(summaryText)}</span>
  </summary>
  <ul class="pair-round-summary-list">${rows}</ul>
</details>`;
}

export const PAIR_CARDS_CSS = `
.pk-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.pair-card {
  background: var(--raise);
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 18px 20px;
  min-width: 0;
}
.pair-card-eyebrow {
  font: 600 11px/1 var(--sans);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--fg-3);
  margin-bottom: 6px;
}
.pair-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.pair-card-title {
  margin: 0;
  font-size: 15.5px;
  line-height: 1.35;
  font-weight: 620;
  color: var(--fg);
}
.pair-card-sub,
.pair-task-summary {
  margin: 6px 0 0;
  font-size: 13.5px;
  color: var(--fg-2);
}
.pair-empty-state {
  margin: 4px 0 0;
  font-size: 14px;
  color: var(--fg-2);
}
.pair-agreed-list {
  padding: 6px 20px;
}
.pair-agreed-rows {
  list-style: none;
  margin: 0;
  padding: 0;
}
.pair-agreed-item {
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
}
.pair-agreed-item:last-child {
  border-bottom: 0;
}
.pair-agreed-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.pair-agreed-title {
  font-weight: 580;
  font-size: 14px;
  color: var(--fg);
}
.pair-agreed-detail {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--fg-2);
}
.pair-agreed-source {
  margin-top: 6px;
  font-size: 12px;
  color: var(--fg-3);
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.pair-source-quote {
  font-style: italic;
}
.pk-sig {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font: 600 11px/1.2 var(--sans);
  background: var(--accent-soft);
  color: var(--accent);
}
.pk-pulse {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  flex: none;
  box-shadow: 0 0 0 3px var(--accent-soft);
  animation: pair-pulse 1.8s ease-in-out infinite;
}
@keyframes pair-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.88); }
}
.pair-running-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  font: 550 11.5px/1.2 var(--sans);
  background: var(--accent-soft);
  color: var(--accent);
}
.pair-declined-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  font: 550 11.5px/1.2 var(--sans);
  background: var(--wash-2);
  color: var(--fg-3);
}
.pair-step-list,
.pair-progress-rows {
  list-style: none;
  margin: 12px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.pair-step-row,
.pair-progress-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13.5px;
  color: var(--fg);
}
.pair-step-row[data-status="queued"] .pair-step-label {
  color: var(--fg-2);
}
.pair-step-ic {
  width: 14px;
  height: 14px;
  display: inline-grid;
  place-items: center;
  flex: none;
}
.pair-step-ic.done {
  color: var(--ok);
}
.pair-step-ic.done svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pair-step-ic.queued {
  width: 8px;
  height: 8px;
  margin: 0 3px;
  border-radius: 50%;
  border: 1.5px solid var(--fg-3);
}
.pair-plan-toggle-row {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}
.pair-switch {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  background: transparent;
  border: 0;
  padding: 2px 0;
  color: var(--fg-2);
  font: 500 13px/1.2 var(--sans);
  cursor: pointer;
}
.pair-switch-track {
  width: 32px;
  height: 18px;
  border-radius: 999px;
  background: var(--wash-2);
  border: 1px solid var(--line-2);
  position: relative;
  transition: background 0.16s var(--ease), border-color 0.16s var(--ease);
}
.pair-switch-thumb {
  position: absolute;
  top: 1px;
  left: 1px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--raise);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
  transition: transform 0.16s var(--ease);
}
.pair-switch[aria-checked="true"] .pair-switch-track {
  background: var(--accent);
  border-color: var(--accent);
}
.pair-switch[aria-checked="true"] .pair-switch-thumb {
  transform: translateX(14px);
}
.pair-prop-acts {
  margin-top: 14px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.pk-btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
}
.pk-btn.pair-btn-quiet {
  color: var(--fg-2);
}
.pair-proposal-card.is-declined {
  opacity: 0.72;
}
.pair-progress-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.pair-progress-name {
  font-weight: 560;
  font-size: 13.5px;
}
.pair-progress-detail {
  font-size: 12.5px;
  color: var(--fg-2);
}
.pair-step-ic.clock {
  color: var(--fg-3);
}
.pair-step-ic.clock svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pair-round-elapsed {
  font: 450 12px/1 var(--mono);
  color: var(--fg-3);
  font-variant-numeric: tabular-nums;
}
.pair-progress-segments {
  display: flex;
  gap: 4px;
  margin: 12px 0 10px;
}
.pair-progress-segments i {
  flex: 1;
  height: 5px;
  border-radius: 999px;
  background: var(--line);
}
.pair-progress-segments i.done {
  background: var(--accent);
}
.pair-progress-segments i.now {
  background: var(--accent);
  animation: pair-seg-breathe 2s ease-in-out infinite;
}
@keyframes pair-seg-breathe {
  50% { opacity: 0.35; }
}
.pair-prog-list,
.pair-round-summary-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.pair-prog-row,
.pair-round-summary-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 0;
  font-size: 13.5px;
  color: var(--fg);
}
.pair-prog-li[data-state="queued"] .pair-prog-title {
  color: var(--fg-2);
}
.pair-prog-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pair-prog-meta {
  font: 400 12px/1 var(--sans);
  color: var(--fg-3);
  flex: none;
  font-variant-numeric: tabular-nums;
}
summary.pair-prog-expandable {
  list-style: none;
  cursor: pointer;
}
summary.pair-prog-expandable::-webkit-details-marker {
  display: none;
}
summary.pair-prog-expandable .pair-prog-meta::after {
  content: " ▾";
}
.pair-prog-item[open] > summary.pair-prog-expandable .pair-prog-meta::after {
  content: " ▴";
}
.pair-prog-note {
  margin: 2px 0 6px 24px;
  font-size: 12.5px;
  color: var(--fg-2);
  overflow-wrap: anywhere;
}
.pair-prog-note-age {
  color: var(--fg-3);
  font-size: 11.5px;
  margin-left: 6px;
}
.pair-round-summary {
  background: var(--raise);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 10px 14px;
}
.pair-round-summary-head {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  list-style: none;
  font-size: 13px;
  font-weight: 520;
  color: var(--fg-2);
}
.pair-round-summary-head::-webkit-details-marker {
  display: none;
}
.pair-round-summary-label {
  flex: 1;
  min-width: 0;
}
.pair-round-summary-head::after {
  content: "▾";
  color: var(--fg-3);
  font-size: 11.5px;
}
.pair-round-summary[open] > .pair-round-summary-head::after {
  content: "▴";
}
.pair-round-summary-list {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}
.pair-progress-time {
  font: 400 12px/1 var(--mono);
  color: var(--fg-3);
  flex: none;
}
@media (prefers-reduced-motion: reduce) {
  .pk-pulse,
  .pair-progress-segments i.now {
    animation: none;
  }
}
`.trim();
