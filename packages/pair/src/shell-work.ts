import type { FeedbackBatch } from "@ryansaxe/pair-protocol";
import type {
  LiveRun,
  StatusLine,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  renderIdleWorkProgressCard,
  renderRoundProgressCard,
  renderRoundTimingSummary,
} from "./cards/pair-cards.ts";
import type {
  InProgressPageCardInput,
  RoundProgressItem,
} from "./cards/pair-cards.ts";
import type {
  PairPage,
  PairPageProgressLogEntry,
  PairRound,
  PairSession,
} from "./session-types.ts";
import type { RoundProgressSummary } from "./shared/work-copy.ts";

export interface ShellLiveContext {
  readonly liveStatus?: StatusLine;
  readonly liveRuns?: Readonly<Record<string, LiveRun>>;
  readonly pendingFeedback?: readonly FeedbackBatch[];
}

function getLatestLiveStepText(run?: LiveRun): string | undefined {
  const last = run?.steps.at(-1)?.text.trim();
  return last ? last : undefined;
}

function mergeProgressLogWithLiveRun(
  pageLog: readonly PairPageProgressLogEntry[] | undefined,
  liveRun?: LiveRun,
): PairPageProgressLogEntry[] | undefined {
  const base = pageLog ? [...pageLog] : [];
  if (!liveRun || liveRun.steps.length === 0) {
    return base.length > 0 ? base : undefined;
  }
  const seen = new Set(base.map((entry) => `${entry.at}|${entry.note}`));
  for (const step of liveRun.steps) {
    const note = step.text.trim();
    if (!note) continue;
    const key = `${step.at}|${note}`;
    if (seen.has(key)) continue;
    seen.add(key);
    base.push({ at: step.at, note });
  }
  return base.toSorted((a, b) => a.at.localeCompare(b.at));
}

function pickLiveNote(page: PairPage, liveRun: LiveRun): string | undefined {
  const liveNote = getLatestLiveStepText(liveRun);
  if (
    liveNote !== undefined &&
    (!page.progressNote || liveRun.updatedAt >= page.updatedAt)
  ) {
    return liveNote;
  }
  return page.progressNote;
}

export function resolveLivePageCardInput(
  page: PairPage,
  live?: ShellLiveContext,
): InProgressPageCardInput {
  const liveRun = live?.liveRuns?.[page.id];
  if (!liveRun) {
    return {
      id: page.id,
      title: page.title,
      status: page.status,
      progressNote: page.progressNote,
      startedAt: page.startedAt,
      updatedAt: page.updatedAt,
      progressLog: page.progressLog,
    };
  }
  const status =
    page.status === "pending" && liveRun.state === "running"
      ? "started"
      : page.status;
  return {
    id: page.id,
    title: page.title,
    status,
    progressNote: pickLiveNote(page, liveRun),
    startedAt: page.startedAt ?? liveRun.startedAt,
    updatedAt:
      liveRun.updatedAt > page.updatedAt ? liveRun.updatedAt : page.updatedAt,
    progressLog: mergeProgressLogWithLiveRun(page.progressLog, liveRun),
  };
}

export function hasActiveRoundBuild(
  session: PairSession,
  round: PairRound,
  live?: ShellLiveContext,
): boolean {
  const hasActivePage = round.pages.some(
    (p) =>
      p.status === "started" ||
      p.status === "pending" ||
      (p.status !== "published" && live?.liveRuns?.[p.id]?.state === "running"),
  );
  if (hasActivePage) return true;
  return session.progress.some((entry) => entry.status === "running");
}

export function hasActiveLiveWork(live?: ShellLiveContext): boolean {
  if (!live) return false;
  if ((live.pendingFeedback?.length ?? 0) > 0) return true;
  if (live.liveStatus?.state === "running") return true;
  return Object.values(live.liveRuns ?? {}).some(
    (run) => run.state === "running",
  );
}

export function computeRoundProgressSummary(
  session: PairSession,
  round: PairRound,
  live?: ShellLiveContext,
): RoundProgressSummary {
  const activePage =
    round.pages.find(
      (p) =>
        p.status === "started" ||
        (p.status !== "published" &&
          live?.liveRuns?.[p.id]?.state === "running"),
    ) ?? round.pages.find((p) => p.status === "pending");
  if (activePage) {
    const done = round.pages.filter((p) => p.status === "published").length;
    return {
      active: true,
      title: activePage.title,
      done,
      total: round.pages.length,
    };
  }
  const runningEntry = session.progress.find((e) => e.status === "running");
  if (runningEntry) {
    const done = session.progress.filter((e) => e.status === "done").length;
    return {
      active: true,
      title: runningEntry.name,
      done,
      total: session.progress.length,
    };
  }
  return {
    active: false,
    title: "",
    done: round.pages.length,
    total: round.pages.length,
  };
}

function mapPageToProgressState(
  page: PairPage,
  liveRun?: LiveRun,
): RoundProgressItem["state"] {
  if (page.status === "published") return "done";
  if (page.status === "started" || liveRun?.state === "running") return "now";
  return "queued";
}

function mapWorkStepToProgressState(
  status: "done" | "running" | "queued",
): RoundProgressItem["state"] {
  if (status === "done") return "done";
  if (status === "running") return "now";
  return "queued";
}

function resolveProgressPageHref(options: {
  readonly sid: string;
  readonly pid: string;
  readonly roundNumber: number;
  readonly isLatest: boolean;
  readonly state: RoundProgressItem["state"];
}): string | undefined {
  if (options.state === "queued") return undefined;
  if (options.isLatest) return `/s/${options.sid}/p/${options.pid}`;
  return `/s/${options.sid}/r/${options.roundNumber}/p/${options.pid}`;
}

function buildPageProgressItem(options: {
  readonly sid: string;
  readonly roundNumber: number;
  readonly isLatest: boolean;
  readonly page: PairPage;
  readonly liveRun?: LiveRun;
}): RoundProgressItem {
  const { sid, roundNumber, isLatest, page, liveRun } = options;
  const state = mapPageToProgressState(page, liveRun);
  const pid = encodeURIComponent(page.id);
  const liveNote = getLatestLiveStepText(liveRun);
  const preferLiveNote =
    liveNote !== undefined &&
    (!page.progressNote || (liveRun && liveRun.updatedAt >= page.updatedAt));
  return {
    id: page.id,
    title: page.title,
    state,
    href: resolveProgressPageHref({ sid, pid, roundNumber, isLatest, state }),
    note: preferLiveNote ? liveNote : page.progressNote,
    startedAt: page.startedAt ?? liveRun?.startedAt,
    updatedAt:
      liveRun && liveRun.updatedAt > page.updatedAt
        ? liveRun.updatedAt
        : page.updatedAt,
  };
}

function buildRoundProgressItems(
  session: PairSession,
  round: PairRound,
  live?: ShellLiveContext,
): RoundProgressItem[] {
  const isLatest = round.number === session.round;
  const sid = encodeURIComponent(session.id);
  if (round.pages.length > 0) {
    return round.pages.map((page) =>
      buildPageProgressItem({
        sid,
        roundNumber: round.number,
        isLatest,
        page,
        liveRun: live?.liveRuns?.[page.id],
      }),
    );
  }
  return session.progress.map((entry) => ({
    id: entry.id,
    title: entry.name,
    state: mapWorkStepToProgressState(entry.status),
    note: entry.detail,
    updatedAt: entry.updatedAt,
  }));
}

function resolveFeedbackCardTitle(
  round: PairRound,
  latestBatch?: FeedbackBatch,
): string {
  if (!latestBatch) return "Agent activity";
  if (latestBatch.intent === "write-plan") return "Working on plan";
  if (latestBatch.intent === "update-plan") return "Updating plan";
  if (latestBatch.intent === "build") return "Building approved plan";
  if (latestBatch.intent === "start-proposal") return "Starting proposal";
  const targetRound =
    round.pages.length === 0 ? round.number : round.number + 1;
  return `Working on Round ${targetRound}`;
}

function mapRunToProgressItem(run: LiveRun): RoundProgressItem {
  const latestText = getLatestLiveStepText(run);
  const isDefaultAgent = run.label === "Agent";
  return {
    id: run.runId,
    title: isDefaultAgent ? (latestText ?? "Working") : run.label,
    state: run.state === "running" ? "now" : "done",
    note: isDefaultAgent ? undefined : latestText,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
  };
}

function mapMainStepsToProgressItems(main: LiveRun): RoundProgressItem[] {
  return main.steps.map((step, index) => ({
    id: `main-step-${index + 1}`,
    title: step.text,
    state: step.status === "running" ? "now" : "done",
    startedAt: step.status === "running" ? step.at : undefined,
    updatedAt: step.at,
  }));
}

function buildPendingFeedbackFallbackItem(
  latestBatch?: FeedbackBatch,
): RoundProgressItem {
  if (!latestBatch) {
    return {
      id: "feedback-pending",
      title: "Reviewing your feedback",
      state: "now",
    };
  }
  const summary = latestBatch.summary?.trim();
  return {
    id: latestBatch.id,
    title: "Reviewing your feedback",
    state: "now",
    ...(summary ? { note: summary } : {}),
    startedAt: latestBatch.createdAt,
    updatedAt: latestBatch.createdAt,
  };
}

function isThreadLiveRun(run: LiveRun): boolean {
  return run.runId.startsWith("thread:");
}

function buildLiveRunProgressItems(
  runs: readonly LiveRun[],
  latestBatch?: FeedbackBatch,
): {
  readonly items: RoundProgressItem[];
  readonly threadItems: RoundProgressItem[];
} {
  const nonThread = runs.filter((run) => !isThreadLiveRun(run));
  const threadRuns = runs.filter(isThreadLiveRun);
  const threadItems = threadRuns.map(mapRunToProgressItem);
  const onlyMain = nonThread.length === 1 ? nonThread[0] : undefined;
  if (onlyMain && onlyMain.runId === "main" && onlyMain.steps.length > 0) {
    return { items: mapMainStepsToProgressItems(onlyMain), threadItems };
  }
  if (nonThread.length > 0) {
    return { items: nonThread.map(mapRunToProgressItem), threadItems };
  }
  if (threadItems.length > 0 && !latestBatch) {
    return { items: [], threadItems };
  }
  return {
    items: [buildPendingFeedbackFallbackItem(latestBatch)],
    threadItems,
  };
}

function selectActiveCardRuns(
  liveRuns: Readonly<Record<string, LiveRun>> | undefined,
  latestBatch?: FeedbackBatch,
): LiveRun[] {
  const all = Object.values(liveRuns ?? {});
  const running = all.filter((run) => run.state === "running");
  if (running.length > 0) {
    return all.filter(
      (run) =>
        run.state === "running" ||
        (latestBatch !== undefined && run.updatedAt >= latestBatch.createdAt),
    );
  }
  if (!latestBatch) return [];
  return all.filter((run) => run.updatedAt >= latestBatch.createdAt);
}

function findMainOrBatchStart(
  runs: readonly LiveRun[],
  latestBatch?: FeedbackBatch,
): string | undefined {
  if (latestBatch?.createdAt) return latestBatch.createdAt;
  const mainRun = runs.find(
    (run) => run.runId === "main" && run.state === "running",
  );
  if (mainRun) return mainRun.startedAt;
  let earliest: string | undefined;
  for (const run of runs) {
    if (run.state !== "running" || run.runId.startsWith("thread:")) continue;
    if (!earliest || run.startedAt < earliest) earliest = run.startedAt;
  }
  return earliest;
}

function findCardStartedAt(
  runs: readonly LiveRun[],
  latestBatch?: FeedbackBatch,
  liveStatus?: StatusLine,
): string | undefined {
  const activeStart = findMainOrBatchStart(runs, latestBatch);
  if (activeStart) return activeStart;
  const mainRun = runs.find((run) => run.runId === "main");
  if (mainRun) {
    return mainRun.startedAt;
  }
  let earliest = liveStatus?.startedAt;
  for (const run of runs) {
    if (!earliest || run.startedAt < earliest) earliest = run.startedAt;
  }
  return earliest;
}

function renderActiveLiveWorkCard(
  round: PairRound,
  live: ShellLiveContext,
): string {
  const latestBatch = live.pendingFeedback?.at(-1);
  const runs = selectActiveCardRuns(live.liveRuns, latestBatch);
  const { items, threadItems } = buildLiveRunProgressItems(runs, latestBatch);
  const startedAt = findCardStartedAt(runs, latestBatch, live.liveStatus);
  const title =
    !latestBatch && items.length === 0 && threadItems.length > 0
      ? "Replying to threads"
      : resolveFeedbackCardTitle(round, latestBatch);
  return renderRoundProgressCard({
    title,
    startedAt,
    items,
    threadItems,
  });
}

function selectRecentDoneItems(
  live: ShellLiveContext | undefined,
): RoundProgressItem[] {
  const runs = live?.liveRuns ? Object.values(live.liveRuns) : [];
  const doneRuns = runs
    .filter((run) => run.state === "done")
    .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, 6);
  return doneRuns.map((run): RoundProgressItem => {
    const lastStep = run.steps.at(-1)?.text;
    const item: {
      id: string;
      title: string;
      state: "done";
      note?: string;
      updatedAt?: string;
    } = {
      id: run.runId,
      title: run.label || "Agent run",
      state: "done",
      updatedAt: run.updatedAt,
    };
    if (lastStep && lastStep !== run.label) item.note = lastStep;
    return item;
  });
}

function resolveActiveRoundStartedAt(
  round: PairRound,
  live?: ShellLiveContext,
): string {
  const liveRuns = live?.liveRuns ? Object.values(live.liveRuns) : [];
  const latestBatch = live?.pendingFeedback?.at(-1);
  return (
    findMainOrBatchStart(liveRuns, latestBatch) ??
    live?.liveStatus?.startedAt ??
    round.startedAt ??
    round.createdAt
  );
}

function isCompletedRound(candidate: PairRound): boolean {
  return (
    candidate.pages.length > 0 &&
    candidate.pages.every((page) => page.status === "published") &&
    Boolean(candidate.completedAt)
  );
}

function findCompletedSummaryRound(
  session: PairSession,
  round: PairRound,
): PairRound | undefined {
  if (round.pages.length > 0) {
    return isCompletedRound(round) ? round : undefined;
  }
  return [...session.rounds]
    .toSorted((a, b) => b.number - a.number)
    .find(isCompletedRound);
}

export function renderWorkProgressSection(
  session: PairSession,
  round: PairRound,
  live?: ShellLiveContext,
): string {
  if (hasActiveRoundBuild(session, round, live)) {
    const items = buildRoundProgressItems(session, round, live);
    if (items.length > 0) {
      return renderRoundProgressCard({
        roundNumber: round.number,
        startedAt: resolveActiveRoundStartedAt(round, live),
        items,
      });
    }
  }
  const blocks: string[] = [];
  if (live && hasActiveLiveWork(live)) {
    blocks.push(renderActiveLiveWorkCard(round, live));
  } else {
    blocks.push(
      renderIdleWorkProgressCard({ recentItems: selectRecentDoneItems(live) }),
    );
  }
  const summaryRound = findCompletedSummaryRound(session, round);
  if (summaryRound?.completedAt) {
    blocks.push(
      renderRoundTimingSummary({
        roundNumber: summaryRound.number,
        startedAt: summaryRound.startedAt ?? summaryRound.createdAt,
        completedAt: summaryRound.completedAt,
        pages: summaryRound.pages,
      }),
    );
  }
  return blocks.join("\n");
}
