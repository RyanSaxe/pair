import type { LiveRun } from "@ryansaxe/pair-protocol/overlay-types";
import { renderProposalCard } from "./cards/pair-cards.ts";
import type { PairProposal, PairSession } from "./session-types.ts";
import {
  WORK_TABS,
  resolveWorkCardStatus,
  type WorkCardStatusKind,
  type WorkTabDefinition,
  type WorkTabId,
} from "./shared/work-copy.ts";
import type { ShellLiveContext } from "./shell-work.ts";

export { WORK_TABS };
export type { WorkTabDefinition, WorkTabId };

export const MAX_WORK_DESCRIPTION_CHARS = 4000;

function resolveProposalWorkTab(
  proposal: Pick<PairProposal, "state">,
): WorkTabId {
  if (proposal.state === "here") return "running";
  if (proposal.state === "open") return "proposed";
  return "done";
}

function partitionProposalsByTab(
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

function resolveDefaultWorkTab(proposals: readonly PairProposal[]): WorkTabId {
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

function findProposalLiveRun(
  proposalId: string,
  live?: ShellLiveContext,
): LiveRun | undefined {
  return live?.liveRuns?.[`work:${proposalId}`] ?? live?.liveRuns?.[proposalId];
}

function hasAnyRunningSessionRun(live?: ShellLiveContext): boolean {
  if (live?.liveStatus?.state === "running") return true;
  return Object.values(live?.liveRuns ?? {}).some(
    (run) => run.state === "running",
  );
}

function pickRunLiveText(run: LiveRun): string | undefined {
  const latest = run.steps.at(-1)?.text.trim();
  if (latest) return latest;
  const label = run.label.trim();
  if (label && label !== "Agent" && label !== run.runId) return label;
  return undefined;
}

function resolveFallbackRunningMeta(live?: ShellLiveContext): {
  readonly liveText?: string;
  readonly liveStartedAt?: string;
} {
  if (!live) return {};
  const mainRun = live.liveRuns?.main;
  if (mainRun?.state === "running") {
    return {
      liveText: pickRunLiveText(mainRun) ?? live.liveStatus?.text.trim(),
      liveStartedAt: mainRun.startedAt,
    };
  }
  if (!live.liveStatus) return {};
  return {
    liveText: live.liveStatus.text.trim(),
    liveStartedAt: live.liveStatus.startedAt,
  };
}

function resolveProposalLiveBinding(options: {
  readonly proposal: PairProposal;
  readonly session: PairSession;
  readonly live?: ShellLiveContext;
  readonly anySessionRunRunning: boolean;
}): {
  readonly statusKind?: WorkCardStatusKind;
  readonly liveText?: string;
  readonly liveStartedAt?: string;
  readonly liveRun?: LiveRun;
} {
  const { proposal, session, live, anySessionRunRunning } = options;
  if (proposal.state === "open" || proposal.state === "declined") return {};
  const workRun = findProposalLiveRun(proposal.id, live);
  const statusKind = resolveWorkCardStatus({
    state: proposal.state,
    planItFirst: proposal.planItFirst,
    sessionPhase: session.phase,
    hasRunningStep: proposal.steps.some((step) => step.status === "running"),
    hasAnySessionRunRunning: anySessionRunRunning,
    workRunState: workRun?.state,
  });
  if (statusKind !== "running") {
    return { statusKind, ...(workRun ? { liveRun: workRun } : {}) };
  }
  if (workRun?.state === "running") {
    return {
      statusKind,
      liveRun: workRun,
      liveText: pickRunLiveText(workRun),
      liveStartedAt: workRun.startedAt,
    };
  }
  return {
    statusKind,
    ...(workRun ? { liveRun: workRun } : {}),
    ...resolveFallbackRunningMeta(live),
  };
}

function renderProposalForWorkList(options: {
  readonly proposal: PairProposal;
  readonly session: PairSession;
  readonly activeTab: WorkTabId;
  readonly live?: ShellLiveContext;
  readonly anySessionRunRunning: boolean;
}): string {
  const { proposal, session, activeTab, live, anySessionRunRunning } = options;
  const workTab = resolveProposalWorkTab(proposal);
  const binding = resolveProposalLiveBinding({
    proposal,
    session,
    live,
    anySessionRunRunning,
  });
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
    sessionPhase: session.phase,
    ...binding,
  });
}

export function renderWorkPageContent(options: {
  readonly session: PairSession;
  readonly progressSection: string;
  readonly live?: ShellLiveContext;
}): string {
  const { session, progressSection, live } = options;
  const groups = partitionProposalsByTab(session.proposals);
  const activeTab = resolveDefaultWorkTab(session.proposals);
  const activeDef =
    WORK_TABS.find((tab) => tab.id === activeTab) ?? WORK_TABS[1];
  const activeCount = groups[activeTab].length;
  const anySessionRunRunning = hasAnyRunningSessionRun(live);

  const tabButtons = WORK_TABS.map((tab) => {
    const selected = tab.id === activeTab;
    const count = groups[tab.id].length;
    return `<button type="button" id="pairWorkTab-${tab.id}" class="pair-work-tab" role="tab" aria-selected="${String(selected)}" aria-controls="pairWorkCards" tabindex="${selected ? "0" : "-1"}" data-work-tab-btn="${tab.id}"><span>${tab.label}</span><span class="pair-work-count" data-work-tab-count="${tab.id}">(${count})</span></button>`;
  }).join("");

  const cardsHtml = session.proposals
    .map((proposal) =>
      renderProposalForWorkList({
        proposal,
        session,
        activeTab,
        live,
        anySessionRunRunning,
      }),
    )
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
