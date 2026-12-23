/**
 * Pure calm minute-step elapsed formatting, per-agent run grouping, and
 * single-owner view-model derivation for the Unified Top-Edge Console.
 */
import type {
  FeedbackState,
  LiveRun,
  LiveRunStep,
  StatusLine,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { PastRevisionConsoleInfo } from "../overlayPresentation.ts";
import type { StatusSlot } from "./dockModel.ts";
import { isOriginRelativeHref } from "./notifications.ts";
import type { StatusVisibility } from "./overlayPrefs.ts";
import type {
  StatusPillAction,
  StatusPillModel,
  StatusPillTone,
  StatusShelfItem,
} from "./status.ts";

export const MINUTE_MS = 60_000;
export const DONE_PILL_DRAIN_MS = 8_000;
export const MAX_DRAWER_STEPS = 5;

export interface CalmElapsedFormat {
  readonly text: string;
  readonly isJustNow: boolean;
  readonly minutes: number;
}

export type CalmStatusKind =
  | "working"
  | "multi_working"
  | "waiting_for_you"
  | "done"
  | "error";

export interface CalmRunSummary {
  readonly runId: string;
  readonly label: string;
  readonly state: "running" | "done" | "error";
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly currentStep: string;
  readonly elapsed: CalmElapsedFormat;
  readonly recentSteps: readonly LiveRunStep[];
  readonly threadId?: string;
  readonly href?: string;
}

export interface CalmStatusSummary {
  readonly kind: CalmStatusKind;
  readonly label: string;
  readonly mobileLabel: string;
  readonly elapsed?: CalmElapsedFormat;
  readonly tickAnchorMs?: number;
  readonly drainRemainingMs?: number;
  readonly runs: readonly CalmRunSummary[];
  readonly hasDrawer: boolean;
}

export type RunFreshness = "fresh" | "aging" | "stale";

export interface ReplyShelfData {
  readonly key: string;
  readonly label: string;
  readonly action: StatusPillAction;
}

export interface ConsoleViewModel {
  readonly primary: StatusPillModel | null;
  readonly shelves: readonly StatusShelfItem[];
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly replyShelf: ReplyShelfData | null;
  readonly attentionKey: string;
  readonly hasDrawer: boolean;
  readonly showDrawer: boolean;
  readonly canRetract: boolean;
  readonly tucked: boolean;
  readonly copyFallbackText: string | null;
  readonly shellClass: string;
  readonly shellTone: StatusPillTone;
  readonly morphKey: string;
}

// ── Calm elapsed & per-agent run grouping ──

const RUN_STATE_ORDER: Readonly<Record<LiveRun["state"], number>> = {
  running: 0,
  error: 1,
  done: 2,
};
const WAITING_FOR_YOU_PATTERN = /^waiting for (?:you|review)\b/i;

export function formatCalmElapsed(elapsedMs: number): CalmElapsedFormat {
  const safeMs = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  const minutes = Math.floor(safeMs / MINUTE_MS);
  if (minutes < 1) return { text: "just now", isJustNow: true, minutes: 0 };
  if (minutes < 60) {
    return { text: `${minutes} min`, isJustNow: false, minutes };
  }
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return {
    text: rem === 0 ? `${hours} h` : `${hours} h ${rem} min`,
    isJustNow: false,
    minutes,
  };
}

export function formatCalmPillText(
  label: string,
  elapsed?: CalmElapsedFormat,
): string {
  return elapsed ? `${label} · ${elapsed.text}` : label;
}

export function formatCalmMobileText(
  mobileLabel: string,
  elapsed?: CalmElapsedFormat,
): string {
  return !elapsed || elapsed.isJustNow
    ? mobileLabel
    : `${mobileLabel} · ${elapsed.text}`;
}

export function msUntilNextMinuteBoundary(
  startedAtMs: number,
  nowMs: number,
): number {
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(nowMs)) {
    return MINUTE_MS;
  }
  const rem = Math.max(0, nowMs - startedAtMs) % MINUTE_MS;
  return rem === 0 ? MINUTE_MS : MINUTE_MS - rem;
}

function parseTs(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function elapsedFromIso(
  startedAt: string | undefined,
  endMs: number,
): CalmElapsedFormat {
  const startMs = parseTs(startedAt);
  if (startMs === null || !Number.isFinite(endMs)) return formatCalmElapsed(0);
  return formatCalmElapsed(Math.max(0, endMs - startMs));
}

function readOptionalStr(obj: object, key: string): string | undefined {
  const raw: unknown = Reflect.get(obj, key);
  return typeof raw === "string" && raw.trim().length > 0
    ? raw.trim()
    : undefined;
}

export function extractThreadIdFromRunId(
  runId: string,
  threads?: readonly Thread[],
): string | undefined {
  if (!runId.startsWith("thread:")) return undefined;
  const tail = runId.slice("thread:".length).trim();
  if (!tail) return undefined;
  if (threads?.some((t) => t.id === tail)) return tail;
  const lastColon = tail.lastIndexOf(":");
  return lastColon >= 0 && lastColon < tail.length - 1
    ? tail.slice(lastColon + 1)
    : tail;
}

function fallbackStepText(state: LiveRun["state"]): string {
  if (state === "done") return "Finished";
  return state === "error" ? "Stopped with an error" : "Working";
}

function resolveRunNav(
  run: LiveRun,
  threads?: readonly Thread[],
): { threadId?: string; href?: string } {
  const threadId =
    readOptionalStr(run, "threadId") ??
    extractThreadIdFromRunId(run.runId, threads);
  const rawHref = readOptionalStr(run, "href");
  const href = rawHref && isOriginRelativeHref(rawHref) ? rawHref : undefined;
  return {
    ...(threadId ? { threadId } : {}),
    ...(href ? { href } : {}),
  };
}

function summarizeLiveRun(
  run: LiveRun,
  nowMs: number,
  threads?: readonly Thread[],
): CalmRunSummary {
  const endMs =
    run.state === "running" ? nowMs : (parseTs(run.updatedAt) ?? nowMs);
  const recentSteps = run.steps.slice(-MAX_DRAWER_STEPS);
  return {
    runId: run.runId,
    label: run.label.trim() || "Agent",
    state: run.state,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    currentStep: recentSteps.at(-1)?.text.trim() || fallbackStepText(run.state),
    elapsed: elapsedFromIso(run.startedAt, endMs),
    recentSteps,
    ...resolveRunNav(run, threads),
  };
}

function summarizeStatusLineRun(
  status: StatusLine,
  nowMs: number,
  threads?: readonly Thread[],
): CalmRunSummary {
  const state = status.state ?? "running";
  const startedAt = status.startedAt ?? status.updatedAt;
  const endMs =
    state === "running" ? nowMs : (parseTs(status.updatedAt) ?? nowMs);
  const runId = status.targetId || "agent";
  const threadId =
    extractThreadIdFromRunId(runId, threads) ??
    (threads?.some((t) => t.id === runId) ? runId : undefined);
  return {
    runId,
    label: "Agent",
    state,
    startedAt,
    updatedAt: status.updatedAt,
    currentStep: status.text,
    elapsed: elapsedFromIso(startedAt, endMs),
    recentSteps: [{ text: status.text, at: status.updatedAt, status: state }],
    ...(threadId ? { threadId } : {}),
  };
}

function compareRuns(a: LiveRun, b: LiveRun): number {
  const diff = RUN_STATE_ORDER[a.state] - RUN_STATE_ORDER[b.state];
  if (diff !== 0) return diff;
  return a.state === "running"
    ? a.startedAt.localeCompare(b.startedAt)
    : b.updatedAt.localeCompare(a.updatedAt);
}

export function groupRunsForDrawer(
  feedback: FeedbackState,
  nowMs: number,
): CalmRunSummary[] {
  const entries = feedback.runs ? Object.values(feedback.runs) : [];
  if (entries.length > 0) {
    return entries
      .toSorted(compareRuns)
      .map((run) => summarizeLiveRun(run, nowMs, feedback.threads));
  }
  return feedback.status?.text
    ? [summarizeStatusLineRun(feedback.status, nowMs, feedback.threads)]
    : [];
}

function extremaTimestamp(
  runs: readonly CalmRunSummary[],
  field: "startedAt" | "updatedAt",
  mode: "min" | "max",
): number | null {
  let acc: number | null = null;
  for (const run of runs) {
    const ms = parseTs(run[field]);
    if (ms === null) continue;
    if (acc === null || (mode === "min" ? ms < acc : ms > acc)) acc = ms;
  }
  return acc;
}

function deriveDoneSummary(
  runs: readonly CalmRunSummary[],
  nowMs: number,
): CalmStatusSummary | null {
  const completedAtMs = extremaTimestamp(runs, "updatedAt", "max");
  if (completedAtMs === null) return null;
  const sinceDone = Math.max(0, nowMs - completedAtMs);
  if (sinceDone >= DONE_PILL_DRAIN_MS) return null;
  const recent = runs.filter((run) => {
    const updated = parseTs(run.updatedAt);
    return updated !== null && completedAtMs - updated <= DONE_PILL_DRAIN_MS;
  });
  const activeWave = recent.length > 0 ? recent : runs.slice(0, 1);
  if (activeWave.every((run) => Boolean(run.threadId))) return null;
  const startMs =
    extremaTimestamp(activeWave, "startedAt", "min") ?? completedAtMs;
  return {
    kind: "done",
    label: "Done",
    mobileLabel: "Done",
    elapsed: formatCalmElapsed(Math.max(0, completedAtMs - startMs)),
    drainRemainingMs: DONE_PILL_DRAIN_MS - sinceDone,
    runs: activeWave,
    hasDrawer: activeWave.length > 0,
  };
}

function deriveRunningSummary(
  running: readonly CalmRunSummary[],
  allRuns: readonly CalmRunSummary[],
  nowMs: number,
): CalmStatusSummary {
  if (running.length > 1) {
    const startMs = extremaTimestamp(running, "startedAt", "min");
    return {
      kind: "multi_working",
      label: `${running.length} agents working`,
      mobileLabel: `${running.length} working`,
      elapsed:
        startMs === null
          ? formatCalmElapsed(0)
          : formatCalmElapsed(Math.max(0, nowMs - startMs)),
      tickAnchorMs: startMs ?? nowMs,
      runs: allRuns,
      hasDrawer: true,
    };
  }
  const single = running[0];
  return {
    kind: "working",
    label: "Working",
    mobileLabel: "Working",
    elapsed: single?.elapsed ?? formatCalmElapsed(0),
    tickAnchorMs: parseTs(single?.startedAt) ?? nowMs,
    runs: allRuns,
    hasDrawer: true,
  };
}

function isWaitingForYouStatus(feedback: FeedbackState): boolean {
  if (feedback.runs && Object.keys(feedback.runs).length > 0) return false;
  const st = feedback.status;
  if (!st?.text || st.state === "done" || st.state === "error") return false;
  return WAITING_FOR_YOU_PATTERN.test(st.text.trim());
}

export function deriveCalmLiveStatus(
  feedback: FeedbackState,
  nowMs: number = Date.now(),
): CalmStatusSummary | null {
  if (isWaitingForYouStatus(feedback)) {
    return {
      kind: "waiting_for_you",
      label: "Waiting for you",
      mobileLabel: "Waiting",
      runs: [],
      hasDrawer: false,
    };
  }
  const runs = groupRunsForDrawer(feedback, nowMs);
  if (runs.length === 0) return null;
  const running = runs.filter((run) => run.state === "running");
  if (running.length > 0) return deriveRunningSummary(running, runs, nowMs);
  if (runs.some((run) => run.state === "error")) {
    return {
      kind: "error",
      label: "Agent stopped",
      mobileLabel: "Stopped",
      runs,
      hasDrawer: true,
    };
  }
  return deriveDoneSummary(runs, nowMs);
}

function fallbackRunningStatusMs(feedback: FeedbackState): number | null {
  if (isWaitingForYouStatus(feedback)) return null;
  const st = feedback.status;
  if (!st?.text || (st.state ?? "running") !== "running") return null;
  return parseTs(st.startedAt ?? st.updatedAt);
}

function collectRunningStartMs(feedback: FeedbackState): number[] {
  const starts: number[] = [];
  for (const run of Object.values(feedback.runs ?? {})) {
    if (run.state === "running") {
      const ms = parseTs(run.startedAt);
      if (ms !== null) starts.push(ms);
    }
  }
  if (starts.length > 0) return starts;
  const fallback = fallbackRunningStatusMs(feedback);
  return fallback === null ? [] : [fallback];
}

export function nextRunsMinuteBoundaryMs(
  feedback: FeedbackState,
  nowMs: number,
): number | null {
  const starts = collectRunningStartMs(feedback);
  if (starts.length === 0) return null;
  return starts.reduce(
    (min, startMs) => Math.min(min, msUntilNextMinuteBoundary(startMs, nowMs)),
    MINUTE_MS,
  );
}

// ── Top-Edge Console view model ──

const CHIP_TONE_CLASS: Readonly<Record<StatusPillTone, string>> = {
  accent: "tec-chip is-accent",
  ok: "tec-chip is-ok",
  warn: "tec-chip is-warn",
  danger: "tec-chip",
  neutral: "tec-chip",
};

export function resolveStatusSlotAttrs(slot: StatusSlot): {
  readonly edge: "top" | "bottom";
  readonly align: "left" | "center" | "right";
} {
  const edge = slot.startsWith("b") ? "bottom" : "top";
  if (slot.endsWith("l")) return { edge, align: "left" };
  return { edge, align: slot.endsWith("r") ? "right" : "center" };
}

export function resolveRunFreshness(
  run: CalmRunSummary,
  staleRunMinutes: number,
  nowMs: number = Date.now(),
): RunFreshness {
  if (run.state !== "running" || staleRunMinutes <= 0) return "fresh";
  const updatedMs = parseTs(run.updatedAt);
  if (updatedMs === null) return "fresh";
  const quietMs = Math.max(0, nowMs - updatedMs);
  if (quietMs >= staleRunMinutes * MINUTE_MS) return "stale";
  const agingMinutes = Math.max(2, Math.floor(staleRunMinutes / 2));
  return quietMs >= agingMinutes * MINUTE_MS ? "aging" : "fresh";
}

export function formatUpdatedAgo(updatedAt: string, nowMs?: number): string {
  const updatedMs = parseTs(updatedAt);
  if (updatedMs === null) return "";
  const totalMin = Math.floor(
    Math.max(0, (nowMs ?? updatedMs) - updatedMs) / MINUTE_MS,
  );
  if (totalMin < 1) return "Updated just now";
  if (totalMin < 60) return `Updated ${totalMin} min ago`;
  const hours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  return remMin > 0
    ? `Updated ${hours} h ${remMin} min ago`
    : `Updated ${hours} h ago`;
}

export function runThreadId(run: CalmRunSummary): string | undefined {
  return run.threadId ?? extractThreadIdFromRunId(run.runId);
}

export function isRunJumpable(
  run: CalmRunSummary,
  openThreadId?: string | null,
): boolean {
  const tid = runThreadId(run);
  return tid ? tid !== openThreadId : Boolean(run.href);
}

export function isRunCurrentlyOpen(
  run: CalmRunSummary,
  openThreadId?: string | null,
): boolean {
  const tid = runThreadId(run);
  return Boolean(tid && openThreadId && tid === openThreadId);
}

export function resolveRunAction(run: CalmRunSummary): StatusPillAction | null {
  const threadId = runThreadId(run);
  if (threadId) return { kind: "open_thread", threadId };
  return run.href ? { kind: "navigate_href", href: run.href } : null;
}

export function resolveChipClass(
  tone: StatusPillTone,
  opts?: { primary?: boolean; actionTone?: "accent" | "ok" | "neutral" },
): string {
  if (opts?.primary) {
    return tone === "danger" ? "tec-chip is-danger" : "tec-chip is-primary";
  }
  if (opts?.actionTone === "accent") return "tec-chip is-accent";
  if (opts?.actionTone === "ok") return "tec-chip is-ok";
  return CHIP_TONE_CLASS[tone];
}

export function hasInlineChips(item: StatusShelfItem): boolean {
  return Boolean(
    item.retryTarget || item.copyText || (item.actionLabel && item.action),
  );
}

export function canRetractStatus(status: StatusPillModel): boolean {
  if (status.dismissKey) return false;
  const kind = status.action?.kind;
  return (
    kind !== "cancel_pick" &&
    kind !== "cancel_capture" &&
    kind !== "undo_delete"
  );
}

export function hasStatusDrawer(status: StatusPillModel): boolean {
  if (!status.drawerEnabled) return false;
  return (status.runs?.length ?? 0) > 0 || status.drawerOfflineHandoff === true;
}

export function buildReplyShelfData(
  status: StatusPillModel | null,
  dismissed: ReadonlySet<string>,
): ReplyShelfData | null {
  if (!status?.secondaryLabel || !status.secondaryAction) return null;
  const suffix =
    status.secondaryAction.kind === "open_thread"
      ? status.secondaryAction.threadId
      : status.secondaryAction.kind;
  const key = `${status.secondaryLabel}:${suffix}`;
  return dismissed.has(key)
    ? null
    : { key, label: status.secondaryLabel, action: status.secondaryAction };
}

function isUrgentStatus(status: StatusPillModel): boolean {
  if (status.tone === "danger") return true;
  if (status.tone === "warn" && !status.busy) return true;
  const kind = status.action?.kind;
  return kind === "reload_revision" || kind === "open_thread";
}

export function statusAttentionKey(status: StatusPillModel | null): string {
  if (!status) return "idle";
  const shelfKey = (status.shelves ?? [])
    .map((item) => item.dismissKey ?? `${item.tone}:${item.text}`)
    .join("|");
  const secondaryKey = status.secondaryLabel ?? "";
  if (status.idle && !secondaryKey && !shelfKey) return "idle";
  const urgentKey = isUrgentStatus(status)
    ? `${status.tone}:${status.text}:${status.action?.kind ?? ""}`
    : "calm";
  return `${urgentKey}#${secondaryKey}#${shelfKey}`;
}

function isInteractiveToolStatus(status: StatusPillModel): boolean {
  const kind = status.action?.kind;
  return (
    kind === "cancel_pick" ||
    kind === "cancel_capture" ||
    kind === "undo_delete"
  );
}

function stackUnderIdle(
  status: StatusPillModel | null,
  idleStatus: StatusPillModel | null | undefined,
): StatusPillModel | null {
  if (!idleStatus || !status || status.busy || status.drawerEnabled) {
    return null;
  }
  const { shelves, ...head } = status;
  const stacked = shelves?.length ? [head, ...shelves] : [head];
  const bypassSuppress =
    Boolean(idleStatus.bypassSuppress) ||
    stacked.some((item) => Boolean(item.bypassSuppress));
  return {
    ...idleStatus,
    ...(bypassSuppress ? { bypassSuppress: true } : {}),
    shelves: [...(idleStatus.shelves ?? []), ...stacked],
  };
}

export function resolveUnsuppressedStatus(
  status: StatusPillModel | null,
  idleStatus: StatusPillModel | null | undefined,
  opts: {
    readonly hidden: boolean;
    readonly statusVisibility: StatusVisibility;
  },
): StatusPillModel | null {
  if (opts.hidden) return null;
  const keepIdle =
    opts.statusVisibility === "visible" || opts.statusVisibility === "tucked";
  const raw = keepIdle
    ? (stackUnderIdle(status, idleStatus) ?? status ?? idleStatus ?? null)
    : status;
  if (
    raw &&
    opts.statusVisibility === "hidden" &&
    !isInteractiveToolStatus(raw)
  ) {
    return null;
  }
  return raw;
}

function buildConsoleMorphKey(opts: {
  readonly primary: StatusPillModel | null;
  readonly shelves: readonly StatusShelfItem[];
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly replyShelfKey: string;
  readonly tucked: boolean;
  readonly showDrawer: boolean;
  readonly hasCopyFallback: boolean;
  readonly drawerMorphTick: number;
}): string {
  if (!opts.primary && !opts.pastRevision) return "hidden";
  const s = opts.primary;
  return JSON.stringify([
    opts.tucked,
    opts.showDrawer,
    opts.hasCopyFallback,
    s && [
      s.tone,
      Boolean(s.busy),
      s.calmLabel,
      s.text,
      s.elapsedText,
      s.action?.kind,
      s.dismissKey,
      s.runs?.map(
        (r) => `${r.runId}:${r.state}:${r.recentSteps.length}:${r.currentStep}`,
      ),
    ],
    opts.shelves.map(
      (x) =>
        `${x.dismissKey ?? ""}:${x.tone}:${x.text}:${x.action?.kind ?? ""}`,
    ),
    opts.pastRevision?.currentRevision,
    opts.pastRevision?.latestRevision,
    opts.replyShelfKey,
    opts.drawerMorphTick,
  ]);
}

function resolveTuckedFlag(opts: {
  readonly canRetract: boolean;
  readonly hasAnyShelf: boolean;
  readonly statusVisibility: StatusVisibility;
  readonly attentionKey: string;
  readonly tuckedForKey: string | null;
  readonly expandedForKey: string | null;
}): boolean {
  if (!opts.canRetract || opts.hasAnyShelf) return false;
  return opts.statusVisibility === "tucked"
    ? opts.expandedForKey !== opts.attentionKey
    : opts.tuckedForKey === opts.attentionKey;
}

function resolveShellStyle(opts: {
  readonly tucked: boolean;
  readonly showDrawer: boolean;
  readonly hasCopyFallback: boolean;
  readonly hasAnyShelf: boolean;
  readonly status: StatusPillModel | null;
  readonly pastRevision: PastRevisionConsoleInfo | null;
}): { readonly shellClass: string; readonly shellTone: StatusPillTone } {
  const isCard =
    !opts.tucked &&
    (opts.showDrawer || opts.hasCopyFallback || opts.hasAnyShelf);
  const shellClass = opts.tucked
    ? "tec is-tucked"
    : "tec" + (isCard ? " is-card" : "");
  const shellTone: StatusPillTone =
    opts.status?.tone ?? (opts.pastRevision ? "warn" : "neutral");
  return { shellClass, shellTone };
}

function resolveCopyFallback(
  status: StatusPillModel | null,
  copyFallback: { readonly key: string; readonly text: string } | null,
  attentionKey: string,
): string | null {
  if (!status || copyFallback?.key !== attentionKey) return null;
  return copyFallback.text;
}

export function deriveConsoleModel(opts: {
  readonly status: StatusPillModel | null;
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly dismissedReplies: ReadonlySet<string>;
  readonly statusVisibility: StatusVisibility;
  readonly drawerOpen: boolean;
  readonly tuckedForKey: string | null;
  readonly expandedForKey: string | null;
  readonly copyFallback: { readonly key: string; readonly text: string } | null;
  readonly drawerMorphTick: number;
}): ConsoleViewModel {
  const { status, pastRevision } = opts;
  const shelves = status?.shelves ?? [];
  const replyShelf = buildReplyShelfData(status, opts.dismissedReplies);
  const attentionKey = statusAttentionKey(status);
  const hasDrawer = status !== null && hasStatusDrawer(status);
  const canRetract = status !== null && canRetractStatus(status);
  const showDrawer = hasDrawer && opts.drawerOpen;
  const copyFallbackText = resolveCopyFallback(
    status,
    opts.copyFallback,
    attentionKey,
  );
  const hasAnyShelf = Boolean(pastRevision || replyShelf || shelves.length > 0);
  const tucked = resolveTuckedFlag({
    canRetract,
    hasAnyShelf,
    statusVisibility: opts.statusVisibility,
    attentionKey,
    tuckedForKey: opts.tuckedForKey,
    expandedForKey: opts.expandedForKey,
  });
  const { shellClass, shellTone } = resolveShellStyle({
    tucked,
    showDrawer,
    hasCopyFallback: copyFallbackText !== null,
    hasAnyShelf,
    status,
    pastRevision,
  });
  return {
    primary: status,
    shelves,
    pastRevision,
    replyShelf,
    attentionKey,
    hasDrawer,
    showDrawer,
    canRetract,
    tucked,
    copyFallbackText,
    shellClass,
    shellTone,
    morphKey: buildConsoleMorphKey({
      primary: status,
      shelves,
      pastRevision,
      replyShelfKey: replyShelf?.key ?? "",
      tucked,
      showDrawer,
      hasCopyFallback: copyFallbackText !== null,
      drawerMorphTick: opts.drawerMorphTick,
    }),
  };
}
