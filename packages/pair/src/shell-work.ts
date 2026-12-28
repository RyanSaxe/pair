import type { FeedbackBatch } from "@ryansaxe/pair-protocol";
import type {
  LiveRun,
  StatusLine,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  renderIdleWorkProgressCard,
  renderProposalCard,
  renderRoundProgressCard,
  renderRoundTimingSummary,
} from "./cards/pair-cards.ts";
import type {
  InProgressPageCardInput,
  RoundProgressItem,
  WorkCardLive,
} from "./cards/pair-cards.ts";
import type {
  PairPage,
  PairProposal,
  PairRound,
  PairSession,
} from "./session-types.ts";
import { roundRoute } from "./shared/routes.ts";
import {
  WORK_EMPTY_MESSAGES,
  WORK_TABS,
  resolveWorkCardStatus,
} from "./shared/work-copy.ts";
import type {
  RoundProgressSummary,
  WorkTabDefinition,
  WorkTabId,
} from "./shared/work-copy.ts";

export { WORK_TABS };
export type { WorkTabDefinition, WorkTabId };

export interface ShellLiveContext {
  readonly liveStatus?: StatusLine;
  readonly liveRuns?: Readonly<Record<string, LiveRun>>;
  readonly pendingFeedback?: readonly FeedbackBatch[];
}

const latestStepText = (run: LiveRun | undefined): string | undefined =>
  run?.steps.at(-1)?.text.trim() || undefined;

const isThreadRun = (run: LiveRun): boolean => run.runId.startsWith("thread:");

function resolvePageNote(
  page: PairPage,
  run: LiveRun | undefined,
): string | undefined {
  const isFresher =
    !page.progressNote || (run && run.updatedAt >= page.updatedAt);
  return (isFresher ? latestStepText(run) : undefined) ?? page.progressNote;
}

function mergeProgressLogs(
  page: PairPage,
  run: LiveRun | undefined,
): Array<{ readonly at: string; readonly note: string }> {
  const merged = new Map(
    (page.progressLog ?? []).map((e) => [`${e.at}|${e.note}`, e]),
  );
  for (const { at, text } of run?.steps ?? []) {
    const note = text.trim();
    if (note) merged.set(`${at}|${note}`, { at, note });
  }
  return [...merged.values()].toSorted((a, b) => a.at.localeCompare(b.at));
}

export function resolveLivePageCardInput(
  page: PairPage,
  live?: ShellLiveContext,
): InProgressPageCardInput {
  const run = live?.liveRuns?.[page.id];
  const isLiveStarted = page.status === "pending" && run?.state === "running";
  return {
    id: page.id,
    title: page.title,
    status: isLiveStarted ? "started" : page.status,
    progressNote: resolvePageNote(page, run),
    startedAt: page.startedAt ?? run?.startedAt,
    updatedAt:
      run && run.updatedAt > page.updatedAt ? run.updatedAt : page.updatedAt,
    progressLog: mergeProgressLogs(page, run),
  };
}

function hasRunInState(
  { liveRuns = {}, liveStatus }: ShellLiveContext,
  state: "running" | "error",
): boolean {
  return (
    liveStatus?.state === state ||
    Object.values(liveRuns).some((run) => run.state === state)
  );
}

export function computeRoundProgressSummary(
  round: PairRound,
  live?: ShellLiveContext,
): RoundProgressSummary {
  const { pages } = round;
  const active =
    pages.find(
      (p) =>
        p.status === "started" ||
        (p.status === "pending" && live?.liveRuns?.[p.id]?.state === "running"),
    ) ?? pages.find((p) => p.status === "pending");
  return {
    active: active !== undefined,
    title: active?.title ?? "",
    done: pages.filter((p) => p.status === "published").length,
    total: pages.length,
  };
}

const FEEDBACK_CARD_TITLES: ReadonlyMap<string, string> = new Map([
  ["write-plan", "Working on plan"],
  ["update-plan", "Updating plan"],
  ["build", "Building approved plan"],
  ["start-proposal", "Starting proposal"],
]);

function resolveRunLabel(
  run: LiveRun,
  proposals: readonly PairProposal[],
): string | undefined {
  const label = run.label.trim();
  if (label && label !== "Agent" && label !== run.runId) return label;
  const id = run.runId.startsWith("work:") ? run.runId.slice(5) : run.runId;
  return proposals.find((p) => p.id === id)?.title;
}

function runStateToItemState(
  state: "running" | "done" | "error" | undefined,
): RoundProgressItem["state"] {
  if (state === "running") return "now";
  return state === "error" ? "error" : "done";
}

function toRunItem(
  run: LiveRun,
  proposals: readonly PairProposal[],
): RoundProgressItem {
  const text = latestStepText(run);
  const label = resolveRunLabel(run, proposals);
  return {
    id: run.runId,
    title: label ?? text ?? "Working",
    state: runStateToItemState(run.state),
    note: label ? text : undefined,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
  };
}

function resolveWorkStart(
  runs: readonly LiveRun[],
  batch: FeedbackBatch | undefined,
): string | undefined {
  const running = runs.filter(
    (run) => run.state === "running" && !isThreadRun(run),
  );
  return (
    batch?.createdAt ??
    running.find((run) => run.runId === "main")?.startedAt ??
    running.flatMap((r) => r.startedAt ?? []).toSorted()[0]
  );
}

function buildLiveItems(options: {
  readonly runs: readonly LiveRun[];
  readonly proposals: readonly PairProposal[];
  readonly batch: FeedbackBatch | undefined;
  readonly hasThreads: boolean;
}): RoundProgressItem[] {
  const { runs, proposals, batch, hasThreads } = options;
  const [first] = runs;
  if (runs.length === 1 && first?.runId === "main" && first.steps.length > 0) {
    return first.steps.map(({ text, at, status }, index) => ({
      id: `main-step-${index + 1}`,
      title: text,
      state: runStateToItemState(status),
      startedAt: at,
      updatedAt: at,
    }));
  }
  if (runs.length > 0) return runs.map((run) => toRunItem(run, proposals));
  if (!batch) {
    return hasThreads
      ? []
      : [
          {
            id: "feedback-pending",
            title: "Reviewing your feedback",
            state: "now",
          },
        ];
  }
  return [
    {
      id: batch.id,
      title: "Reviewing your feedback",
      state: "now",
      note: batch.summary,
      startedAt: batch.createdAt,
    },
  ];
}

function resolveLiveCardTitle(options: {
  readonly batch: FeedbackBatch | undefined;
  readonly round: PairRound;
  readonly runs: readonly LiveRun[];
  readonly hasItems: boolean;
}): string {
  const { batch, round, runs, hasItems } = options;
  if (batch) {
    const target = round.pages.length === 0 ? round.number : round.number + 1;
    return (
      FEEDBACK_CARD_TITLES.get(batch.intent ?? "") ??
      `Working on Round ${target}`
    );
  }
  const hasError = runs.some((r) => r.state === "error");
  const hasRunning = runs.some((r) => r.state === "running");
  if (hasError && !hasRunning) return "Agent error";
  return hasItems ? "Agent activity" : "Replying to threads";
}

function renderLiveWorkCard(
  session: PairSession,
  round: PairRound,
  live: ShellLiveContext,
): string {
  const batch = live.pendingFeedback?.at(-1);
  const runs = Object.values(live.liveRuns ?? {}).filter(
    (run) =>
      run.state === "running" ||
      run.state === "error" ||
      (batch && run.updatedAt >= batch.createdAt),
  );
  const threads = runs.filter(isThreadRun);
  const items = buildLiveItems({
    runs: runs.filter((run) => !isThreadRun(run)),
    proposals: session.proposals,
    batch,
    hasThreads: threads.length > 0,
  });
  const earliest = [live.liveStatus, ...runs]
    .flatMap((s) => s?.startedAt ?? [])
    .toSorted()[0];
  return renderRoundProgressCard({
    title: resolveLiveCardTitle({
      batch,
      round,
      runs,
      hasItems: items.length > 0,
    }),
    startedAt: resolveWorkStart(runs, batch) ?? earliest,
    items,
    threadItems: threads.map((run) => toRunItem(run, session.proposals)),
  });
}

function renderRoundSummary(session: PairSession, round: PairRound): string {
  const candidates =
    round.pages.length > 0
      ? [round]
      : session.rounds.toSorted((a, b) => b.number - a.number);
  const built = candidates.find(
    ({ pages, completedAt }) =>
      completedAt &&
      pages.length > 0 &&
      pages.every((page) => page.status === "published"),
  );
  if (!built?.completedAt) return "";
  return renderRoundTimingSummary({
    roundNumber: built.number,
    startedAt: built.startedAt ?? built.createdAt,
    completedAt: built.completedAt,
    pages: built.pages,
  });
}

function renderBuildingCard(
  session: PairSession,
  round: PairRound,
  live: ShellLiveContext,
): string {
  const { liveRuns = {}, liveStatus, pendingFeedback } = live;
  const pageIds = new Set(round.pages.map((p) => p.id));
  const extraRuns = Object.values(liveRuns).filter(
    (run) =>
      !pageIds.has(run.runId) &&
      (run.state === "running" || run.state === "error"),
  );
  return renderRoundProgressCard({
    roundNumber: round.number,
    startedAt:
      resolveWorkStart(Object.values(liveRuns), pendingFeedback?.at(-1)) ??
      liveStatus?.startedAt ??
      round.startedAt ??
      round.createdAt,
    items: round.pages.map((page) => {
      const run = liveRuns[page.id];
      let state: RoundProgressItem["state"] = "queued";
      if (page.status === "published") state = "done";
      else if (page.status === "started" || run?.state === "running") {
        state = "now";
      }
      return {
        id: page.id,
        title: page.title,
        state,
        href: roundRoute(session, round.number, page.id),
        note: resolvePageNote(page, run),
        startedAt: page.startedAt ?? run?.startedAt,
        updatedAt: page.updatedAt,
      };
    }),
    activityItems: extraRuns
      .filter((r) => !isThreadRun(r))
      .map((r) => toRunItem(r, session.proposals)),
    threadItems: extraRuns
      .filter(isThreadRun)
      .map((r) => toRunItem(r, session.proposals)),
    hasActiveRuns: hasRunInState(live, "running"),
  });
}

export function renderWorkProgressSection(
  session: PairSession,
  round: PairRound,
  live: ShellLiveContext = {},
): string {
  if (round.pages.some((page) => page.status !== "published")) {
    return renderBuildingCard(session, round, live);
  }
  const isWorking =
    hasRunInState(live, "running") ||
    hasRunInState(live, "error") ||
    Boolean(live.pendingFeedback?.length);
  const recent = Object.values(live.liveRuns ?? {})
    .filter((run) => run.state === "done")
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 6)
    .map((run) => ({
      id: run.runId,
      title:
        resolveRunLabel(run, session.proposals) ?? (run.label || "Agent run"),
      state: "done" as const,
    }));
  const card = isWorking
    ? renderLiveWorkCard(session, round, live)
    : renderIdleWorkProgressCard(recent);
  return `${card}\n${renderRoundSummary(session, round)}`;
}

const PLUS_ICON_SVG =
  '<svg viewBox="0 0 14 14" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M7 2.5v9M2.5 7h9"/></svg>';

function resolveProposalTab({ state }: PairProposal): WorkTabId {
  if (state === "here" || state === "sub") return "running";
  return state === "open" ? "proposed" : "done";
}

export function countProposedWorkItems(
  proposals: readonly PairProposal[],
): number {
  return proposals.filter((p) => resolveProposalTab(p) === "proposed").length;
}

function runText(run: LiveRun): string | undefined {
  const label = run.label.trim();
  const isGeneric = label === "Agent" || label === run.runId;
  return latestStepText(run) ?? (isGeneric ? undefined : label);
}

function resolveLiveTextAndStart(
  run: LiveRun | undefined,
  live: ShellLiveContext,
): { readonly liveText?: string; readonly liveStartedAt?: string } {
  if (run && run.state !== "done") {
    return { liveText: runText(run), liveStartedAt: run.startedAt };
  }
  const status = live.liveStatus;
  const main = live.liveRuns ? live.liveRuns.main : undefined;
  if (main && main.state === "running") {
    return {
      liveText: runText(main) ?? status?.text,
      liveStartedAt: main.startedAt,
    };
  }
  return status
    ? { liveText: status.text, liveStartedAt: status.startedAt }
    : {};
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
    hasAnySessionRunRunning: hasRunInState(live, "running"),
    workRunState: run?.state,
  });
  return { statusKind, liveRun: run, ...resolveLiveTextAndStart(run, live) };
}

type ActivityTabState = "idle" | "live" | "error";

interface WorkActivitySummary {
  readonly activeCount: number;
  readonly state: ActivityTabState;
}

const ACTIVITY_TAB_STYLES: Readonly<
  Record<
    ActivityTabState,
    { readonly suffix: string; readonly indicator: string }
  >
> = {
  idle: { suffix: "", indicator: "" },
  live: {
    suffix: " is-live",
    indicator:
      '<span class="pk-pulse pair-work-tab-pulse" data-key="pulse" aria-hidden="true"></span>',
  },
  error: {
    suffix: " is-error",
    indicator:
      '<span class="pair-work-tab-dot is-error" data-key="dot" aria-hidden="true"></span>',
  },
};

function countExtraRuns(
  live: ShellLiveContext,
  excludedIds: ReadonlySet<string>,
  state: "running" | "error",
): number {
  return Object.values(live.liveRuns ?? {}).filter(
    (run) => !excludedIds.has(run.runId) && run.state === state,
  ).length;
}

function computeWorkActivitySummary(
  round: PairRound | undefined,
  live: ShellLiveContext,
): WorkActivitySummary {
  const pages = round ? round.pages : [];
  const unpublished = pages.filter((page) => page.status !== "published");
  const excludedIds = new Set(unpublished.map((page) => page.id));
  const activeWork =
    unpublished.length + countExtraRuns(live, excludedIds, "running");
  const pendingCount = live.pendingFeedback ? live.pendingFeedback.length : 0;
  const statusState = live.liveStatus ? live.liveStatus.state : undefined;
  if (activeWork > 0 || pendingCount > 0 || statusState === "running") {
    return {
      state: "live",
      activeCount: activeWork || Math.max(1, pendingCount),
    };
  }
  const errorExtra = countExtraRuns(live, excludedIds, "error");
  if (errorExtra > 0 || statusState === "error") {
    return { state: "error", activeCount: Math.max(1, errorExtra) };
  }
  return { state: "idle", activeCount: 0 };
}

function renderActivityTabButton(
  selected: boolean,
  activity: WorkActivitySummary,
): string {
  const { suffix, indicator } = ACTIVITY_TAB_STYLES[activity.state];
  const countEl =
    activity.activeCount > 0
      ? `<span class="pair-work-count${suffix}" data-key="count" data-work-tab-count="activity">(${activity.activeCount})</span>`
      : "";
  return `<button type="button" id="pairWorkTab-activity" class="pair-work-tab pair-work-tab-activity${suffix}" role="tab" aria-selected="${selected}" aria-controls="pairWorkCards" tabindex="${selected ? "0" : "-1"}" data-work-tab-btn="activity" data-key="tab-activity">${indicator}<span class="pair-work-tab-label" data-key="label">Activity</span>${countEl}</button>`;
}

export function renderWorkPageContent(options: {
  readonly session: PairSession;
  readonly round?: PairRound;
  readonly progressSection: string;
  readonly live?: ShellLiveContext;
}): string {
  const { session, round, progressSection, live = {} } = options;
  const { proposals } = session;
  const countIn = (tab: WorkTabId): number =>
    proposals.filter((p) => resolveProposalTab(p) === tab).length;
  const activeTab: WorkTabId =
    countIn("proposed") > 0
      ? "proposed"
      : (WORK_TABS.find((t) => t.id !== "activity" && countIn(t.id) > 0)?.id ??
        "proposed");
  const activity = computeWorkActivitySummary(
    round ?? session.rounds.at(-1),
    live,
  );

  const tabButtons = WORK_TABS.map(({ id, label }) => {
    const selected = id === activeTab;
    if (id === "activity") return renderActivityTabButton(selected, activity);
    return `<button type="button" id="pairWorkTab-${id}" class="pair-work-tab" role="tab" aria-selected="${selected}" aria-controls="pairWorkCards" tabindex="${selected ? "0" : "-1"}" data-key="tab-${id}" data-work-tab-btn="${id}"><span>${label}</span><span class="pair-work-count" data-work-tab-count="${id}">(${countIn(id)})</span></button>`;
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

  return `<div class="pair-work-head">
  <h1>Work</h1>
  <button type="button" class="pair-work-new-btn" data-work-new-toggle="1" aria-expanded="false">${PLUS_ICON_SVG}<span>New item</span></button>
</div>
<div class="pair-work-tabs-wrap" data-work-tabs-wrap="1" data-work-active-tab="${activeTab}">
  <div class="pair-work-tabs" role="tablist" aria-label="Work tabs">${tabButtons.join("")}<span class="pair-work-tab-ink" data-work-tab-ink="1" aria-hidden="true"></span></div>
  <div class="pk-stack pair-work-cards" id="pairWorkCards" role="tabpanel" aria-labelledby="pairWorkTab-${activeTab}" data-work-cards="1">
    ${cards.join("\n")}
    <div class="pk-stack pair-work-activity-panel" data-work-activity-panel="1" data-key="activity-panel"${activeTab === "activity" ? "" : " hidden"}>${progressSection}</div>
    <p class="pair-work-empty" data-work-empty="1"${activeTab === "activity" || countIn(activeTab) > 0 ? " hidden" : ""}>${WORK_EMPTY_MESSAGES[activeTab]}</p>
  </div>
</div>`;
}
