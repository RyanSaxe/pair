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
  resolveWorkCardBadgeClass,
} from "../shared/work-copy.ts";
import type {
  ProposalPrimaryAction,
  WorkCardStatusKind,
  WorkTabId,
} from "../shared/work-copy.ts";
import {
  CHEVRON,
  PULSE,
  countLabel,
  elapsedTime,
  iconSvg,
  paragraph,
  relativeTime,
  statusDot,
} from "./markup.ts";

const MAX_ACTIVITY_ROWS = 20;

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

function renderAgreedItem(item: PairAgreedItem): string {
  const id = item.id ? escapeHtml(item.id) : "";
  const idAttrs = id ? ` id="agreed-${id}" data-agreed-id="${id}"` : "";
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
  return `<li class="pair-agreed-item"${idAttrs}>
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

function renderStepList(steps: readonly PairWorkStep[]): string {
  if (steps.length === 0) return "";
  const rows = steps.map(
    ({ id, label, status }, index) =>
      `<li class="pair-step-row" data-key="${escapeHtml(id ?? `step-${index + 1}`)}" data-status="${status}">${statusDot("pair-step-ic", status)}<span class="pair-step-label">${escapeHtml(label)}</span></li>`,
  );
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
  if (live.statusKind !== "running") return "";
  const text = live.liveText?.trim();
  const textEl = text
    ? `<p class="pair-work-live-text" data-work-live-text="1">${escapeHtml(text)}</p>`
    : "";
  const elapsed = elapsedTime("pair-work-live-elapsed", live.liveStartedAt);
  return textEl || elapsed
    ? `<div class="pair-work-live" data-work-live="1">${textEl}${elapsed}</div>`
    : "";
}

function renderActivityLog(run: LiveRun | undefined): string {
  const steps = run?.steps.slice(-MAX_ACTIVITY_ROWS) ?? [];
  if (steps.length === 0) return "";
  const rows = steps.map(({ text, at, status = "done" }) => {
    const key = escapeHtml(`${at}:${text}`);
    return `<li class="pair-work-activity-row" data-key="${key}" data-status="${status}">${statusDot("pair-step-ic", status)}<span class="pair-work-activity-note">${escapeHtml(text)}</span>${relativeTime("pair-work-activity-time", at)}</li>`;
  });
  return `<details class="pair-work-activity" data-work-activity="1">
  <summary class="pair-work-activity-head">
    <span class="pair-work-activity-label">Activity</span>
    <span class="pair-work-activity-count" data-work-activity-count="1">${countLabel(steps.length, "step")}</span>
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
  const steps = renderStepList(proposal.steps);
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
      aside: "",
      body: [
        paragraph("pair-prop-origin", proposal.savedDraft ? "Draft" : ""),
        delivers,
        images,
        steps,
        renderProposalFooter(proposal),
      ],
    };
  }
  return {
    className: "pair-work-card",
    aside: renderStatusBadge(live.statusKind),
    body: [
      delivers,
      renderLiveStrip(live),
      renderActivityLog(live.liveRun),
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
