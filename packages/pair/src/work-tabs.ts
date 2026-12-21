import { renderProposalCard } from "./cards/pair-cards.ts";
import type { PairProposal, PairSession } from "./session-types.ts";

export type WorkTabId = "running" | "proposed" | "done";

export interface WorkTabDefinition {
  readonly id: WorkTabId;
  readonly label: string;
  readonly empty: string;
}

export const WORK_TABS: readonly WorkTabDefinition[] = [
  {
    id: "running",
    label: "Running",
    empty: "No work is running in this session.",
  },
  {
    id: "proposed",
    label: "Proposed",
    empty: "No proposed work.",
  },
  {
    id: "done",
    label: "Done",
    empty: "No work is done yet.",
  },
] as const;

export const MAX_WORK_DESCRIPTION_CHARS = 4000;

export function resolveProposalWorkTab(
  proposal: Pick<PairProposal, "state">,
): WorkTabId {
  if (proposal.state === "here") return "running";
  if (proposal.state === "open") return "proposed";
  return "done";
}

export function partitionProposalsByTab(
  proposals: readonly PairProposal[],
): Record<WorkTabId, PairProposal[]> {
  const groups: Record<WorkTabId, PairProposal[]> = {
    running: [],
    proposed: [],
    done: [],
  };
  for (const proposal of proposals) {
    groups[resolveProposalWorkTab(proposal)].push(proposal);
  }
  return groups;
}

export function resolveDefaultWorkTab(
  proposals: readonly PairProposal[],
): WorkTabId {
  const groups = partitionProposalsByTab(proposals);
  if (groups.proposed.length > 0) return "proposed";
  for (const tab of WORK_TABS) {
    if (groups[tab.id].length > 0) return tab.id;
  }
  return "proposed";
}

export function countProposedWorkItems(
  proposals: readonly PairProposal[],
): number {
  let count = 0;
  for (const proposal of proposals) {
    if (resolveProposalWorkTab(proposal) === "proposed") {
      count += 1;
    }
  }
  return count;
}

const CHECKBOX_MARK_SVG =
  '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.2 6.3 4.8 8.9 9.8 3.3" stroke="currentColor"/></svg>';
const PLUS_ICON_SVG =
  '<svg viewBox="0 0 14 14" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M7 2.5v9M2.5 7h9"/></svg>';
const PAPERCLIP_ICON_SVG =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>';
const CLOSE_ICON_SVG =
  '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

const PLACE_OPTIONS = [
  {
    value: "here",
    title: "Here",
    description: "This agent builds it in this session.",
  },
  {
    value: "sub",
    title: "Sub-session",
    description: "A child agent builds it separately.",
  },
  {
    value: "agent",
    title: "New agent",
    description: "A fresh agent builds it on its own.",
  },
] as const;

export function renderNewWorkItemForm(): string {
  const placeRows = PLACE_OPTIONS.map((opt) => {
    const checked = opt.value === "here" ? " checked" : "";
    return `<label class="pair-new-work-place-opt">
  <input type="radio" name="pairNewWorkPlace" value="${opt.value}" data-new-work-place="${opt.value}"${checked} />
  <span class="pair-new-work-place-body">
    <span class="pair-new-work-place-title">${opt.title}</span>
    <span class="pair-new-work-place-desc">${opt.description}</span>
  </span>
</label>`;
  }).join("\n");

  return `<dialog id="pairNewWorkPanel" class="pair-new-work-panel pair-new-work-dialog" data-new-work-panel="1" data-pair-ignore="1" aria-labelledby="pairNewWorkDialogTitle">
  <form class="pair-new-work-form" data-new-work-form="1" novalidate>
    <div class="pair-new-work-hd">
      <h2 id="pairNewWorkDialogTitle" class="pair-new-work-title">New work item</h2>
      <button type="button" class="pair-new-work-close" data-new-work-cancel="1" aria-label="Close">${CLOSE_ICON_SVG}</button>
    </div>
    <div class="pair-new-work-body">
      <div class="pair-new-work-field">
        <label class="pair-new-work-label" for="pairNewWorkTitle">Title</label>
        <input id="pairNewWorkTitle" type="text" class="pair-new-work-input" name="title" maxlength="240" required autocomplete="off" placeholder="Short title for the work" data-new-work-title="1" />
      </div>
      <div class="pair-new-work-field">
        <div class="pair-new-work-label-row">
          <label class="pair-new-work-label" for="pairNewWorkDesc">Description</label>
          <span class="pair-new-work-counter" data-new-work-counter="1">0 / 4,000</span>
        </div>
        <div class="pair-new-work-desc-box">
          <textarea id="pairNewWorkDesc" class="pair-new-work-textarea" name="delivers" rows="4" maxlength="${MAX_WORK_DESCRIPTION_CHARS}" placeholder="What this work should deliver" data-new-work-desc="1"></textarea>
          <div class="pair-new-work-desc-bar">
            <input type="file" accept="image/*" multiple hidden data-new-work-file-input="1" />
            <span class="pair-new-work-upload-status" data-new-work-upload-status="1" hidden></span>
            <button type="button" class="pair-new-work-icon-btn" data-new-work-attach="1" aria-label="Attach images" title="Attach images">${PAPERCLIP_ICON_SVG}</button>
          </div>
        </div>
      </div>
      <div class="pair-new-work-thumbs" data-new-work-thumbs="1" hidden></div>
      <fieldset class="pair-new-work-places">
        <legend class="pair-new-work-label">Where it runs</legend>
        <div class="pair-new-work-place-grid" role="radiogroup" aria-label="Where it runs">
          ${placeRows}
        </div>
      </fieldset>
      <p class="pair-new-work-error" data-new-work-error="1" role="alert" hidden></p>
    </div>
    <div class="pair-new-work-actions">
      <label class="pair-check">
        <input type="checkbox" data-new-work-plan-first="1" />
        <span class="pair-check-box" aria-hidden="true">${CHECKBOX_MARK_SVG}</span>
        <span class="pair-check-label">Plan it first</span>
      </label>
      <div class="pair-new-work-submit-group">
        <button type="button" class="pk-btn" data-new-work-submit="save">Save for later</button>
        <button type="submit" class="pk-btn primary" data-new-work-submit="start">Start</button>
      </div>
    </div>
  </form>
</dialog>`;
}

function renderProposalForWorkList(
  proposal: PairProposal,
  activeTab: WorkTabId,
): string {
  const workTab = resolveProposalWorkTab(proposal);
  return renderProposalCard({
    id: proposal.id,
    title: proposal.title,
    subtitle: proposal.delivers,
    steps: proposal.steps,
    state: proposal.state,
    recommend: proposal.recommend,
    planItFirst: proposal.planItFirst,
    showPlanItFirst: true,
    origin: proposal.origin,
    savedDraft: proposal.savedDraft,
    images: proposal.images,
    startedWords: proposal.startedWords,
    workTab,
    hidden: workTab !== activeTab,
  });
}

export function renderWorkPageContent(options: {
  readonly session: PairSession;
  readonly progressSection: string;
}): string {
  const { session, progressSection } = options;
  const groups = partitionProposalsByTab(session.proposals);
  const activeTab = resolveDefaultWorkTab(session.proposals);
  const activeDef =
    WORK_TABS.find((tab) => tab.id === activeTab) ?? WORK_TABS[1];
  const activeCount = groups[activeTab].length;

  const tabButtons = WORK_TABS.map((tab) => {
    const selected = tab.id === activeTab;
    const count = groups[tab.id].length;
    return `<button type="button" id="pairWorkTab-${tab.id}" class="pair-work-tab" role="tab" aria-selected="${String(selected)}" aria-controls="pairWorkCards" tabindex="${selected ? "0" : "-1"}" data-work-tab-btn="${tab.id}"><span>${tab.label}</span><span class="pair-work-count" data-work-tab-count="${tab.id}">${count}</span></button>`;
  }).join("");

  const cardsHtml = session.proposals
    .map((proposal) => renderProposalForWorkList(proposal, activeTab))
    .join("\n");

  const emptyHidden = activeCount > 0 ? " hidden" : "";
  const emptyText = activeDef ? activeDef.empty : "No proposed work.";
  const progressBlock = progressSection
    ? `<div class="pk-stack pair-work-progress">${progressSection}</div>`
    : "";

  return `<div class="pair-work-head">
  <h1>Work</h1>
  <button type="button" class="pair-work-new-btn" data-work-new-toggle="1" aria-expanded="false" aria-controls="pairNewWorkPanel">${PLUS_ICON_SVG}<span>New work item</span></button>
</div>
${renderNewWorkItemForm()}
${progressBlock}
<div class="pair-work-tabs-wrap" data-work-tabs-wrap="1" data-work-active-tab="${activeTab}">
  <div class="pair-work-tabs" role="tablist" aria-label="Work tabs">${tabButtons}</div>
  <div class="pk-stack pair-work-cards" id="pairWorkCards" role="tabpanel" aria-labelledby="pairWorkTab-${activeTab}" data-work-cards="1">
    ${cardsHtml}
    <p class="pair-work-empty" data-work-empty="1"${emptyHidden}>${emptyText}</p>
  </div>
</div>`;
}
