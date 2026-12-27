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

const MAX_RECENT_RUNS = 6;

export interface ShellLiveContext {
  readonly liveStatus?: StatusLine;
  readonly liveRuns?: Readonly<Record<string, LiveRun>>;
  readonly pendingFeedback?: readonly FeedbackBatch[];
}

export function latestStepText(run: LiveRun | undefined): string | undefined {
  return run?.steps.at(-1)?.text.trim() || undefined;
}

function pageRun(
  page: PairPage,
  live: ShellLiveContext | undefined,
): LiveRun | undefined {
  return live?.liveRuns?.[page.id];
}

/** The page's own note, unless its live run has said something since. */
function resolvePageNote(
  page: PairPage,
  run: LiveRun | undefined,
): string | undefined {
  const isFresher =
    !page.progressNote || (run && run.updatedAt >= page.updatedAt);
  return (isFresher ? latestStepText(run) : undefined) ?? page.progressNote;
}

function mergeProgressLog(
  page: PairPage,
  run: LiveRun | undefined,
): InProgressPageCardInput["progressLog"] {
  const merged = new Map(
    (page.progressLog ?? []).map((entry) => [
      `${entry.at}|${entry.note}`,
      entry,
    ]),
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
  const run = pageRun(page, live);
  return {
    id: page.id,
    title: page.title,
    status:
      page.status === "pending" && run?.state === "running"
        ? "started"
        : page.status,
    progressNote: resolvePageNote(page, run),
    startedAt: page.startedAt ?? run?.startedAt,
    updatedAt:
      run && run.updatedAt > page.updatedAt ? run.updatedAt : page.updatedAt,
    progressLog: mergeProgressLog(page, run),
  };
}

export function hasRunningRun({
  liveRuns = {},
  liveStatus,
}: ShellLiveContext): boolean {
  return (
    liveStatus?.state === "running" ||
    Object.values(liveRuns).some((run) => run.state === "running")
  );
}

function hasErrorRun({ liveRuns = {}, liveStatus }: ShellLiveContext): boolean {
  return (
    liveStatus?.state === "error" ||
    Object.values(liveRuns).some((run) => run.state === "error")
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
        (p.status === "pending" && pageRun(p, live)?.state === "running"),
    ) ?? pages.find((p) => p.status === "pending");
  return {
    active: active !== undefined,
    title: active?.title ?? "",
    done: pages.filter((p) => p.status === "published").length,
    total: pages.length,
  };
}

function buildPageItem(
  session: PairSession,
  round: PairRound,
  options: { readonly page: PairPage; readonly run: LiveRun | undefined },
): RoundProgressItem {
  const { page, run } = options;
  let state: RoundProgressItem["state"] = "queued";
  if (page.status === "published") state = "done";
  else if (page.status === "started" || run?.state === "running") state = "now";
  return {
    id: page.id,
    title: page.title,
    state,
    href: roundRoute(session, round.number, page.id),
    note: resolvePageNote(page, run),
    startedAt: page.startedAt ?? run?.startedAt,
    updatedAt: page.updatedAt,
  };
}

// Intents are free text from the browser, so this must not be a plain object.
const FEEDBACK_CARD_TITLES: ReadonlyMap<string, string> = new Map([
  ["write-plan", "Working on plan"],
  ["update-plan", "Updating plan"],
  ["build", "Building approved plan"],
  ["start-proposal", "Starting proposal"],
]);

function resolveLiveCardTitle(options: {
  readonly round: PairRound;
  readonly batch: FeedbackBatch | undefined;
  readonly onlyThreads: boolean;
  readonly hasError: boolean;
  readonly isRunning: boolean;
}): string {
  const { round, batch, onlyThreads, hasError, isRunning } = options;
  if (!batch) {
    if (hasError && !isRunning) return "Agent error";
    return onlyThreads ? "Replying to threads" : "Agent activity";
  }
  const target = round.pages.length === 0 ? round.number : round.number + 1;
  return (
    FEEDBACK_CARD_TITLES.get(batch.intent ?? "") ?? `Working on Round ${target}`
  );
}

function findProposalForRun(
  runId: string,
  proposals: readonly PairProposal[],
): PairProposal | undefined {
  const id = runId.startsWith("work:") ? runId.slice(5) : runId;
  return proposals.find((p) => p.id === id);
}

function resolveRunLabel(
  run: LiveRun,
  proposals: readonly PairProposal[],
): string | undefined {
  const label = run.label.trim();
  const isGeneric = !label || label === "Agent" || label === run.runId;
  if (!isGeneric) return label;
  return findProposalForRun(run.runId, proposals)?.title;
}

function toRunItemState(run: LiveRun): RoundProgressItem["state"] {
  if (run.state === "running") return "now";
  return run.state === "error" ? "error" : "done";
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
    state: toRunItemState(run),
    note: label ? text : undefined,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
  };
}

function stepStateToItemState(
  status: "running" | "done" | "error" | undefined,
): RoundProgressItem["state"] {
  if (status === "running") return "now";
  return status === "error" ? "error" : "done";
}

function toMainStepItems(main: LiveRun): RoundProgressItem[] {
  return main.steps.map(({ text, at, status }, index) => ({
    id: `main-step-${index + 1}`,
    title: text,
    state: stepStateToItemState(status),
    startedAt: at,
    updatedAt: at,
  }));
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
    return toMainStepItems(first);
  }
  if (runs.length > 0) return runs.map((run) => toRunItem(run, proposals));
  const reviewing = { title: "Reviewing your feedback", state: "now" } as const;
  if (!batch) {
    return hasThreads ? [] : [{ ...reviewing, id: "feedback-pending" }];
  }
  const { id, summary, createdAt } = batch;
  return [{ ...reviewing, id, note: summary, startedAt: createdAt }];
}

const isThreadRun = (run: LiveRun): boolean => run.runId.startsWith("thread:");

function earliestStart(
  sources: ReadonlyArray<{ readonly startedAt?: string } | undefined>,
): string | undefined {
  return sources.flatMap((source) => source?.startedAt ?? []).toSorted()[0];
}

/** Times the current work, never an older thread run that is still open. */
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
    earliestStart(running)
  );
}

function renderLiveWorkCard(
  session: PairSession,
  round: PairRound,
  live: ShellLiveContext,
): string {
  const batch = live.pendingFeedback?.at(-1);
  const all = Object.values(live.liveRuns ?? {});
  const runs = all.filter(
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
  const isRunning = runs.some((run) => run.state === "running");
  const hasError = runs.some((run) => run.state === "error");
  return renderRoundProgressCard({
    title: resolveLiveCardTitle({
      round,
      batch,
      onlyThreads: items.length === 0,
      hasError,
      isRunning,
    }),
    startedAt:
      resolveWorkStart(runs, batch) ??
      earliestStart([live.liveStatus, ...runs]),
    items,
    threadItems: threads.map((run) => toRunItem(run, session.proposals)),
  });
}

function selectRecentRuns(
  session: PairSession,
  { liveRuns = {} }: ShellLiveContext,
): RoundProgressItem[] {
  return Object.values(liveRuns)
    .filter((run) => run.state === "done")
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_RECENT_RUNS)
    .map((run) => ({
      id: run.runId,
      title:
        resolveRunLabel(run, session.proposals) ?? (run.label || "Agent run"),
      state: "done",
    }));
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
  const workStart = resolveWorkStart(
    Object.values(liveRuns),
    pendingFeedback?.at(-1),
  );
  const pageIds = new Set(round.pages.map((page) => page.id));
  const extraRuns = Object.values(liveRuns).filter(
    (run) =>
      !pageIds.has(run.runId) &&
      (run.state === "running" || run.state === "error"),
  );
  const activityItems = extraRuns
    .filter((run) => !isThreadRun(run))
    .map((run) => toRunItem(run, session.proposals));
  const threadItems = extraRuns
    .filter(isThreadRun)
    .map((run) => toRunItem(run, session.proposals));
  return renderRoundProgressCard({
    roundNumber: round.number,
    startedAt:
      workStart ?? liveStatus?.startedAt ?? round.startedAt ?? round.createdAt,
    items: round.pages.map((page) =>
      buildPageItem(session, round, { page, run: pageRun(page, live) }),
    ),
    activityItems,
    threadItems,
    hasActiveRuns: hasRunningRun(live),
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
    hasRunningRun(live) ||
    hasErrorRun(live) ||
    Boolean(live.pendingFeedback?.length);
  const card = isWorking
    ? renderLiveWorkCard(session, round, live)
    : renderIdleWorkProgressCard(selectRecentRuns(session, live));
  return `${card}\n${renderRoundSummary(session, round)}`;
}

const PLUS_ICON_SVG =
  '<svg viewBox="0 0 14 14" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M7 2.5v9M2.5 7h9"/></svg>';

function resolveProposalTab({ state }: PairProposal): WorkTabId {
  if (state === "here" || state === "sub") return "running";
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

function resolveCardLiveText(
  run: LiveRun | undefined,
  live: ShellLiveContext,
): Pick<WorkCardLive, "liveText" | "liveStartedAt"> {
  if (run?.state === "running" || run?.state === "error") {
    return { liveText: runText(run), liveStartedAt: run.startedAt };
  }
  return resolveSessionLiveText(live);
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
  return { statusKind, liveRun: run, ...resolveCardLiveText(run, live) };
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
  <button type="button" class="pair-work-new-btn" data-work-new-toggle="1" aria-expanded="false">${PLUS_ICON_SVG}<span>New item</span></button>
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
