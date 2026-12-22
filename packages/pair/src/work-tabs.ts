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

const PLUS_ICON_SVG =
  '<svg viewBox="0 0 14 14" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M7 2.5v9M2.5 7h9"/></svg>';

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
    return `<button type="button" id="pairWorkTab-${tab.id}" class="pair-work-tab" role="tab" aria-selected="${String(selected)}" aria-controls="pairWorkCards" tabindex="${selected ? "0" : "-1"}" data-work-tab-btn="${tab.id}"><span>${tab.label}</span><span class="pair-work-count" data-work-tab-count="${tab.id}">(${count})</span></button>`;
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
  <button type="button" class="pair-work-new-btn" data-work-new-toggle="1" aria-expanded="false">${PLUS_ICON_SVG}<span>New work item</span></button>
</div>
${progressBlock}
<div class="pair-work-tabs-wrap" data-work-tabs-wrap="1" data-work-active-tab="${activeTab}">
  <div class="pair-work-tabs" role="tablist" aria-label="Work tabs">${tabButtons}<span class="pair-work-tab-ink" data-work-tab-ink="1" aria-hidden="true"></span></div>
  <div class="pk-stack pair-work-cards" id="pairWorkCards" role="tabpanel" aria-labelledby="pairWorkTab-${activeTab}" data-work-cards="1">
    ${cardsHtml}
    <p class="pair-work-empty" data-work-empty="1"${emptyHidden}>${emptyText}</p>
  </div>
</div>`;
}
