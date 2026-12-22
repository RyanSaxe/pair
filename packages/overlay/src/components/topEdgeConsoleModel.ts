/**
 * Pure run-freshness, action, attention-key, and idle-visibility helpers for
 * the Unified Top-Edge Console.
 */
import type { PastRevisionConsoleInfo } from "../overlayPresentation.ts";
import {
  extractThreadIdFromRunId,
  type CalmRunSummary,
} from "../state/calmStatus.ts";
import type { StatusVisibility } from "../state/overlayPrefs.ts";
import type {
  StatusPillAction,
  StatusPillModel,
  StatusPillTone,
} from "../state/status.ts";

export type RunFreshness = "fresh" | "aging" | "stale";

export interface ReplyShelfData {
  readonly key: string;
  readonly label: string;
  readonly action: StatusPillAction;
}

const CHIP_TONE_CLASS: Readonly<Record<StatusPillTone, string>> = {
  accent: "tec-chip is-accent",
  ok: "tec-chip is-ok",
  warn: "tec-chip is-warn",
  danger: "tec-chip",
  neutral: "tec-chip",
};

export function resolveRunFreshness(
  run: CalmRunSummary,
  staleRunMinutes: number,
  nowMs: number = Date.now(),
): RunFreshness {
  if (run.state !== "running" || staleRunMinutes <= 0) return "fresh";
  const updatedMs = Date.parse(run.updatedAt);
  if (!Number.isFinite(updatedMs)) return "fresh";
  const quietMs = Math.max(0, nowMs - updatedMs);
  if (quietMs >= staleRunMinutes * 60_000) return "stale";
  const agingMinutes = Math.max(2, Math.floor(staleRunMinutes / 2));
  if (quietMs >= agingMinutes * 60_000) return "aging";
  return "fresh";
}

export function isRunStale(
  run: CalmRunSummary,
  staleRunMinutes: number,
  nowMs: number = Date.now(),
): boolean {
  return resolveRunFreshness(run, staleRunMinutes, nowMs) === "stale";
}

export function formatUpdatedAgo(updatedAt: string, nowMs?: number): string {
  const updatedMs = Date.parse(updatedAt);
  if (!Number.isFinite(updatedMs)) return "";
  const refMs = nowMs ?? updatedMs;
  const totalMin = Math.floor(Math.max(0, refMs - updatedMs) / 60_000);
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
  if (tid) return tid !== openThreadId;
  return Boolean(run.href);
}

export function isRunCurrentlyOpen(
  run: CalmRunSummary,
  openThreadId?: string | null,
): boolean {
  const tid = runThreadId(run);
  return Boolean(tid && openThreadId && tid === openThreadId);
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

export function hasInlineChips(item: StatusPillModel): boolean {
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

export function hasShelves(
  status: StatusPillModel | null,
  pastRevision: PastRevisionConsoleInfo | null,
  replyShelf: ReplyShelfData | null,
): boolean {
  return Boolean(
    pastRevision ||
    replyShelf ||
    (status?.extraStates && status.extraStates.length > 0),
  );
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
  if (dismissed.has(key)) return null;
  return { key, label: status.secondaryLabel, action: status.secondaryAction };
}

export function resolveRunAction(run: CalmRunSummary): StatusPillAction | null {
  const threadId = runThreadId(run);
  if (threadId) return { kind: "open_thread", threadId };
  if (run.href) return { kind: "navigate_href", href: run.href };
  return null;
}

export function isUrgentStatus(status: StatusPillModel): boolean {
  if (status.tone === "danger") return true;
  if (status.tone === "warn" && !status.busy) return true;
  const kind = status.action?.kind;
  return kind === "reload_revision" || kind === "open_thread";
}

export function statusAttentionKey(status: StatusPillModel | null): string {
  if (!status) return "idle";
  const shelfKey = (status.extraStates ?? [])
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

function isPrimaryAgentStatus(status: StatusPillModel): boolean {
  return Boolean(status.busy) || Boolean(status.drawerEnabled);
}

function flattenStatusForShelf(status: StatusPillModel): StatusPillModel[] {
  if (!status.extraStates || status.extraStates.length === 0) {
    return [status];
  }
  const { extraStates, ...head } = status;
  return [head, ...extraStates];
}

function stackStatusUnderIdle(
  status: StatusPillModel | null,
  idleStatus: StatusPillModel | null | undefined,
): StatusPillModel | null {
  if (!idleStatus || !status || isPrimaryAgentStatus(status)) return null;
  const stacked = flattenStatusForShelf(status);
  const bypassSuppress =
    Boolean(idleStatus.bypassSuppress) ||
    stacked.some((item) => Boolean(item.bypassSuppress));
  return {
    ...idleStatus,
    ...(bypassSuppress ? { bypassSuppress: true } : {}),
    extraStates: [...(idleStatus.extraStates ?? []), ...stacked],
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
    ? (stackStatusUnderIdle(status, idleStatus) ?? status ?? idleStatus ?? null)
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
