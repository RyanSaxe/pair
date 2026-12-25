import type { LiveRun } from "@ryansaxe/pair-protocol/overlay-types";
import { renderProposalCard } from "./cards/pair-cards.ts";
import type { WorkCardLive } from "./cards/pair-cards.ts";
import type { PairProposal, PairSession } from "./session-types.ts";
import {
  WORK_EMPTY_MESSAGES,
  WORK_TABS,
  resolveWorkCardStatus,
} from "./shared/work-copy.ts";
import type { WorkTabDefinition, WorkTabId } from "./shared/work-copy.ts";
import { hasRunningRun, latestStepText } from "./shell-work.ts";
import type { ShellLiveContext } from "./shell-work.ts";

export { WORK_TABS };
export type { WorkTabDefinition, WorkTabId };

const PLUS_ICON_SVG =
  '<svg viewBox="0 0 14 14" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M7 2.5v9M2.5 7h9"/></svg>';

function resolveProposalTab({ state }: PairProposal): WorkTabId {
  if (state === "here") return "running";
  return state === "open" ? "proposed" : "done";
}

function countInTab(
  proposals: readonly PairProposal[],
  tab: WorkTabId,
): number {
  return proposals.filter((p) => resolveProposalTab(p) === tab).length;
}

export function countProposedWorkItems(
  proposals: readonly PairProposal[],
): number {
  return countInTab(proposals, "proposed");
}

function resolveDefaultTab(proposals: readonly PairProposal[]): WorkTabId {
  if (countInTab(proposals, "proposed") > 0) return "proposed";
  const filled = WORK_TABS.find((tab) => countInTab(proposals, tab.id) > 0);
  return filled?.id ?? "proposed";
}

function runText(run: LiveRun): string | undefined {
  const label = run.label.trim();
  const isGeneric = label === "Agent" || label === run.runId;
  return latestStepText(run) ?? (isGeneric ? undefined : label);
}

/** Falls back to the session's main run, then its status line. */
function resolveSessionLiveText({
  liveRuns,
  liveStatus,
}: ShellLiveContext): Pick<WorkCardLive, "liveText" | "liveStartedAt"> {
  const main = liveRuns?.main;
  if (main?.state !== "running") {
    return { liveText: liveStatus?.text, liveStartedAt: liveStatus?.startedAt };
  }
  return {
    liveText: runText(main) ?? liveStatus?.text,
    liveStartedAt: main.startedAt,
  };
}

function resolveCardLive(
  session: PairSession,
  proposal: PairProposal,
  live: ShellLiveContext,
): WorkCardLive {
  const { state, id, planItFirst, steps } = proposal;
  if (state === "open" || state === "declined") return { statusKind: "idle" };
  if (state === "done") return { statusKind: "done" };
  const run = live.liveRuns?.[`work:${id}`] ?? live.liveRuns?.[id];
  const statusKind = resolveWorkCardStatus({
    state,
    planItFirst,
    sessionPhase: session.phase,
    hasRunningStep: steps.some((step) => step.status === "running"),
    hasAnySessionRunRunning: hasRunningRun(live),
    workRunState: run?.state,
  });
  const text =
    run?.state === "running"
      ? { liveText: runText(run), liveStartedAt: run.startedAt }
      : resolveSessionLiveText(live);
  return { statusKind, liveRun: run, ...text };
}

export function renderWorkPageContent(options: {
  readonly session: PairSession;
  readonly progressSection: string;
  readonly live?: ShellLiveContext;
}): string {
  const { session, progressSection, live = {} } = options;
  const { proposals } = session;
  const activeTab = resolveDefaultTab(proposals);

  const tabButtons = WORK_TABS.map(({ id, label }) => {
    const selected = id === activeTab;
    return `<button type="button" id="pairWorkTab-${id}" class="pair-work-tab" role="tab" aria-selected="${selected}" aria-controls="pairWorkCards" tabindex="${selected ? "0" : "-1"}" data-work-tab-btn="${id}"><span>${label}</span><span class="pair-work-count" data-work-tab-count="${id}">(${countInTab(proposals, id)})</span></button>`;
  });
  const cards = proposals.map((proposal) => {
    const tab = resolveProposalTab(proposal);
    return renderProposalCard({
      proposal,
      tab,
      hidden: tab !== activeTab,
      live: resolveCardLive(session, proposal, live),
    });
  });
  const emptyHidden = countInTab(proposals, activeTab) > 0 ? " hidden" : "";

  return `<div class="pair-work-head">
  <h1>Work</h1>
  <button type="button" class="pair-work-new-btn" data-work-new-toggle="1" aria-expanded="false">${PLUS_ICON_SVG}<span>New work item</span></button>
</div>
<div class="pk-stack pair-work-progress">${progressSection}</div>
<div class="pair-work-tabs-wrap" data-work-tabs-wrap="1" data-work-active-tab="${activeTab}">
  <div class="pair-work-tabs" role="tablist" aria-label="Work tabs">${tabButtons.join("")}<span class="pair-work-tab-ink" data-work-tab-ink="1" aria-hidden="true"></span></div>
  <div class="pk-stack pair-work-cards" id="pairWorkCards" role="tabpanel" aria-labelledby="pairWorkTab-${activeTab}" data-work-cards="1">
    ${cards.join("\n")}
    <p class="pair-work-empty" data-work-empty="1"${emptyHidden}>${WORK_EMPTY_MESSAGES[activeTab]}</p>
  </div>
</div>`;
}
