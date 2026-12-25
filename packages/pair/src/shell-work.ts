import type { FeedbackBatch } from "@ryansaxe/pair-protocol";
import type {
  LiveRun,
  StatusLine,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  renderIdleWorkProgressCard,
  renderRoundProgressCard,
  renderRoundTimingSummary,
} from "./cards/round-cards.ts";
import type {
  InProgressPageCardInput,
  RoundProgressItem,
} from "./cards/round-cards.ts";
import type { PairPage, PairRound, PairSession } from "./session-types.ts";
import { roundRoute } from "./shared/routes.ts";
import type { RoundProgressSummary } from "./shared/work-copy.ts";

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

function resolveLiveCardTitle(
  round: PairRound,
  batch: FeedbackBatch | undefined,
  onlyThreads: boolean,
): string {
  if (!batch) return onlyThreads ? "Replying to threads" : "Agent activity";
  const target = round.pages.length === 0 ? round.number : round.number + 1;
  return (
    FEEDBACK_CARD_TITLES.get(batch.intent ?? "") ?? `Working on Round ${target}`
  );
}

function toRunItem(run: LiveRun): RoundProgressItem {
  const text = latestStepText(run);
  const isUnnamed = run.label === "Agent";
  return {
    id: run.runId,
    title: isUnnamed ? (text ?? "Working") : run.label,
    state: run.state === "running" ? "now" : "done",
    note: isUnnamed ? undefined : text,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
  };
}

function toMainStepItems(main: LiveRun): RoundProgressItem[] {
  return main.steps.map(({ text, at, status }, index) => ({
    id: `main-step-${index + 1}`,
    title: text,
    state: status === "running" ? "now" : "done",
    startedAt: at,
    updatedAt: at,
  }));
}

function buildLiveItems(
  runs: readonly LiveRun[],
  batch: FeedbackBatch | undefined,
  hasThreads: boolean,
): RoundProgressItem[] {
  const [first] = runs;
  if (runs.length === 1 && first?.runId === "main" && first.steps.length > 0) {
    return toMainStepItems(first);
  }
  if (runs.length > 0) return runs.map(toRunItem);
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

function renderLiveWorkCard(round: PairRound, live: ShellLiveContext): string {
  const batch = live.pendingFeedback?.at(-1);
  const all = Object.values(live.liveRuns ?? {});
  const runs = all.filter(
    (run) =>
      run.state === "running" || (batch && run.updatedAt >= batch.createdAt),
  );
  const threads = runs.filter(isThreadRun);
  const items = buildLiveItems(
    runs.filter((run) => !isThreadRun(run)),
    batch,
    threads.length > 0,
  );
  return renderRoundProgressCard({
    title: resolveLiveCardTitle(round, batch, items.length === 0),
    startedAt:
      resolveWorkStart(runs, batch) ??
      earliestStart([live.liveStatus, ...runs]),
    items,
    threadItems: threads.map(toRunItem),
  });
}

function selectRecentRuns({
  liveRuns = {},
}: ShellLiveContext): RoundProgressItem[] {
  return Object.values(liveRuns)
    .filter((run) => run.state === "done")
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_RECENT_RUNS)
    .map((run) => ({
      id: run.runId,
      title: run.label || "Agent run",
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
  return renderRoundProgressCard({
    roundNumber: round.number,
    startedAt:
      workStart ?? liveStatus?.startedAt ?? round.startedAt ?? round.createdAt,
    items: round.pages.map((page) =>
      buildPageItem(session, round, { page, run: pageRun(page, live) }),
    ),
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
  const isWorking = hasRunningRun(live) || live.pendingFeedback?.length;
  const card = isWorking
    ? renderLiveWorkCard(round, live)
    : renderIdleWorkProgressCard(selectRecentRuns(live));
  return `${card}\n${renderRoundSummary(session, round)}`;
}
