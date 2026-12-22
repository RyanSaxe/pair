/**
 * Subcomponents and pure helpers for the Unified Top-Edge Console.
 */
import type { ReactElement } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  BellRing,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  X,
} from "lucide-react";
import type {
  DeliveryReceipt,
  LiveRunStep,
} from "@ryansaxe/pair-protocol/overlay-types";
import { copyTextSafely } from "../clipboard.ts";
import {
  MOTION_EASE,
  MOTION_ENTER_MS,
  animateOpenHeight,
  prefersReducedMotion,
} from "../hooks/useMotionPrimitives.ts";
import type { PastRevisionConsoleInfo } from "../overlayPresentation.ts";
import {
  extractThreadIdFromRunId,
  type CalmRunSummary,
} from "../state/calmStatus.ts";
import type {
  StatusPillAction,
  StatusPillModel,
  StatusPillTone,
} from "../state/status.ts";
import type { WakeRetryRequest } from "../transport.ts";

const INLINE_COPY_CONFIRM_MS = 1500;
const PING_CONFIRM_MS = 2500;
const SHELF_FOLD_MS = 190;

export function isRunStale(
  run: CalmRunSummary,
  staleRunMinutes: number,
  nowMs: number = Date.now(),
): boolean {
  if (run.state !== "running" || staleRunMinutes <= 0) return false;
  const updatedMs = Date.parse(run.updatedAt);
  if (!Number.isFinite(updatedMs)) return false;
  return nowMs - updatedMs >= staleRunMinutes * 60_000;
}

const CHIP_TONE_CLASS: Readonly<Record<StatusPillTone, string>> = {
  accent: "tec-chip is-accent",
  ok: "tec-chip is-ok",
  warn: "tec-chip is-warn",
  danger: "tec-chip",
  neutral: "tec-chip",
};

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

function formatStepClock(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function resolveStepState(
  step: LiveRunStep,
  isLast: boolean,
  runState: CalmRunSummary["state"],
): "running" | "done" | "error" {
  if (step.status) return step.status;
  if (runState === "done") return "done";
  if (runState === "error" && isLast) return "error";
  return isLast ? "running" : "done";
}

export function CopyChip(props: {
  readonly text: string;
  readonly label: string;
  readonly tone: StatusPillTone;
  readonly primary?: boolean;
  readonly onFallback?: (text: string) => void;
}): ReactElement {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  return (
    <button
      type="button"
      className={resolveChipClass(props.tone, { primary: props.primary })}
      data-copied={copied ? "true" : undefined}
      onClick={() => {
        void copyTextSafely(props.text).then((ok) => {
          if (!ok) {
            setCopied(false);
            props.onFallback?.(props.text);
            return;
          }
          setCopied(true);
          if (timerRef.current !== null) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            setCopied(false);
          }, INLINE_COPY_CONFIRM_MS);
        });
      }}
    >
      {copied ? (
        <Check size={12} aria-hidden="true" />
      ) : (
        <Copy size={12} aria-hidden="true" />
      )}
      <span>{copied ? "Copied" : props.label}</span>
    </button>
  );
}

export function RetryChip(props: {
  readonly target: WakeRetryRequest;
  readonly tone: StatusPillTone;
  readonly onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const [retrying, setRetrying] = useState(false);
  return (
    <button
      type="button"
      className={resolveChipClass(props.tone)}
      disabled={retrying}
      onClick={() => {
        if (retrying) return;
        setRetrying(true);
        void Promise.resolve(props.onRetryWake(props.target)).finally(() => {
          setRetrying(false);
        });
      }}
    >
      {retrying ? "Retrying…" : "Retry"}
    </button>
  );
}

export function StatusPips(props: {
  readonly status: StatusPillModel;
}): ReactElement | null {
  if (props.status.busy) return null;
  return (
    <span
      className="tec-dot"
      data-tone={props.status.tone}
      aria-hidden="true"
    />
  );
}

interface PrevTimelineSnap {
  keys: Set<string>;
  nodes: Map<string, { readonly clone: HTMLElement; readonly height: number }>;
}

function stepKey(step: LiveRunStep): string {
  return `${step.at}:${step.text}`;
}

function mountExitingStepGhost(
  ol: HTMLOListElement,
  clone: HTMLElement,
  height: number,
): void {
  if (height <= 0 || typeof clone.animate !== "function") return;
  clone.removeAttribute("data-step-key");
  clone.setAttribute("data-step-ghost", "1");
  clone.setAttribute("aria-hidden", "true");
  clone.classList.add("tec-tl-exiting");
  ol.insertBefore(clone, ol.firstChild);
  const anim = clone.animate(
    [
      { height: `${height}px`, opacity: 1, transform: "translateY(0)" },
      { height: "0px", opacity: 0, transform: "translateY(-4px)" },
    ],
    { duration: MOTION_ENTER_MS, easing: MOTION_EASE },
  );
  const cleanup = (): void => {
    if (clone.parentNode) clone.remove();
  };
  anim.addEventListener("finish", cleanup, { once: true });
  anim.addEventListener("cancel", cleanup, { once: true });
}

function animateTimelineDelta(
  ol: HTMLOListElement,
  prev: PrevTimelineSnap | null,
  nextKeys: ReadonlySet<string>,
): void {
  for (const ghost of ol.querySelectorAll("[data-step-ghost]")) {
    ghost.remove();
  }
  if (!prev || prefersReducedMotion()) return;
  for (const [key, entry] of prev.nodes.entries()) {
    if (!nextKeys.has(key)) {
      mountExitingStepGhost(ol, entry.clone, entry.height);
    }
  }
  for (const li of ol.querySelectorAll<HTMLElement>("[data-step-key]")) {
    const key = li.getAttribute("data-step-key");
    if (key && !prev.keys.has(key)) {
      animateOpenHeight(li, {
        durationMs: MOTION_ENTER_MS,
        translateY: 4,
        fromOpacity: 0,
      });
    }
  }
}

function snapshotTimelineNodes(ol: HTMLOListElement): PrevTimelineSnap {
  const keys = new Set<string>();
  const nodes = new Map<
    string,
    { readonly clone: HTMLElement; readonly height: number }
  >();
  for (const li of ol.querySelectorAll<HTMLElement>("[data-step-key]")) {
    const key = li.getAttribute("data-step-key");
    if (!key) continue;
    keys.add(key);
    const clone = li.cloneNode(true);
    if (clone instanceof HTMLElement) {
      nodes.set(key, { clone, height: li.getBoundingClientRect().height });
    }
  }
  return { keys, nodes };
}

function RunTimeline(props: { readonly run: CalmRunSummary }): ReactElement {
  const { run } = props;
  const steps = run.recentSteps;
  const listRef = useRef<HTMLOListElement | null>(null);
  const prevSnapRef = useRef<PrevTimelineSnap | null>(null);

  useLayoutEffect(() => {
    const ol = listRef.current;
    if (!ol) return;
    const nextKeys = new Set(steps.map(stepKey));
    animateTimelineDelta(ol, prevSnapRef.current, nextKeys);
    prevSnapRef.current = snapshotTimelineNodes(ol);
  }, [steps]);

  return (
    <ol ref={listRef} className="tec-tl" aria-label={`${run.label} steps`}>
      {steps.map((step, idx) => {
        const key = stepKey(step);
        const state = resolveStepState(
          step,
          idx === steps.length - 1,
          run.state,
        );
        const clock = formatStepClock(step.at);
        return (
          <li
            key={key}
            data-step-key={key}
            className="tec-tl-item"
            data-state={state}
          >
            <span className="tec-tl-inner">
              {clock && <span className="tec-tl-time">{clock}</span>}
              <span className="tec-tl-text">{step.text}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function RunStateGlyph(props: {
  readonly state: CalmRunSummary["state"];
}): ReactElement {
  if (props.state === "done") {
    return (
      <span className="tec-run-check" aria-hidden="true">
        <Check size={13} strokeWidth={2.5} />
      </span>
    );
  }
  return (
    <span
      className="tec-dot"
      data-tone={props.state === "error" ? "danger" : "accent"}
      aria-hidden="true"
    />
  );
}

function RunRowTrailing(props: {
  readonly jumpable: boolean;
  readonly currentlyOpen: boolean;
  readonly expandable: boolean;
}): ReactElement | null {
  if (props.jumpable) {
    return (
      <span className="tec-row-jump" aria-hidden="true">
        <ArrowUpRight size={14} />
      </span>
    );
  }
  if (props.currentlyOpen) {
    return <span className="tec-row-viewing">Viewing</span>;
  }
  if (props.expandable) {
    return (
      <span className="tec-row-chev" aria-hidden="true">
        <ChevronDown size={13} />
      </span>
    );
  }
  return null;
}

function PingRunButton(props: {
  readonly runId: string;
  readonly label: string;
  readonly onPingRun: (runId: string) => Promise<void> | void;
}): ReactElement {
  const [phase, setPhase] = useState<"idle" | "sending" | "pinged">("idle");
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const handleClick = (event: { stopPropagation: () => void }): void => {
    event.stopPropagation();
    if (phase === "sending") return;
    setPhase("sending");
    void Promise.resolve(props.onPingRun(props.runId)).then(
      () => {
        setPhase("pinged");
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setPhase("idle");
        }, PING_CONFIRM_MS);
      },
      () => {
        setPhase("idle");
      },
    );
  };

  return (
    <button
      type="button"
      className="tec-ping-btn"
      data-ping-run={props.runId}
      data-pinged={phase === "pinged" ? "true" : undefined}
      disabled={phase === "sending"}
      aria-label={
        phase === "pinged"
          ? `Pinged ${props.label}`
          : `Quietly ping ${props.label}`
      }
      title={phase === "pinged" ? "Pinged agent" : "Quietly ping agent"}
      onClick={handleClick}
    >
      {phase === "pinged" ? (
        <>
          <Check size={12} aria-hidden="true" />
          <span>Pinged</span>
        </>
      ) : (
        <BellRing size={13} aria-hidden="true" />
      )}
    </button>
  );
}

function buildRunRowClasses(opts: {
  jumpable: boolean;
  done: boolean;
  interactive: boolean;
}): string {
  return [
    "tec-run-row",
    opts.jumpable ? "is-nav" : "",
    opts.done ? "is-done" : "",
    opts.interactive ? "" : "is-static",
  ]
    .filter(Boolean)
    .join(" ");
}

function RunTimelineFold(props: {
  readonly run: CalmRunSummary;
  readonly visible: boolean;
  readonly open: boolean;
}): ReactElement | null {
  if (!props.visible) return null;
  return (
    <div
      className="tec-timeline-fold"
      data-open={props.open ? "true" : "false"}
      aria-hidden={!props.open}
    >
      <div className="tec-timeline-fold-inner">
        <RunTimeline run={props.run} />
      </div>
    </div>
  );
}

function RunRowCopy(props: {
  readonly run: CalmRunSummary;
  readonly stale: boolean;
  readonly showTimeline: boolean;
}): ReactElement {
  const { run, stale, showTimeline } = props;
  return (
    <span className="tec-run-copy">
      <span className="tec-run-head">
        <span className="tec-run-title">{run.label}</span>
        <span className="tec-run-time" data-stale={stale ? "true" : undefined}>
          {run.elapsed.text}
        </span>
      </span>
      {run.currentStep && !showTimeline && (
        <span className="tec-run-sub">{run.currentStep}</span>
      )}
    </span>
  );
}

export function RunRow(props: {
  readonly run: CalmRunSummary;
  readonly expanded: boolean;
  readonly canToggle: boolean;
  readonly openThreadId?: string | null;
  readonly staleRunMinutes?: number;
  readonly nowMs?: number;
  readonly onToggle: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onPingRun?: (runId: string) => Promise<void> | void;
}): ReactElement {
  const { run, expanded, canToggle, openThreadId, onOpenRun } = props;
  const jumpable = isRunJumpable(run, openThreadId);
  const currentlyOpen = isRunCurrentlyOpen(run, openThreadId);
  const interactive = jumpable || canToggle;
  const hasTimeline = !jumpable && run.recentSteps.length > 0;
  const showTimeline = hasTimeline && expanded;
  const stale = isRunStale(run, props.staleRunMinutes ?? 0, props.nowMs);
  const rowClasses = buildRunRowClasses({
    jumpable,
    done: run.state === "done",
    interactive,
  });

  const inner = (
    <>
      <span className="tec-run-glyph" aria-hidden="true">
        <RunStateGlyph state={run.state} />
      </span>
      <RunRowCopy run={run} stale={stale} showTimeline={showTimeline} />
      <RunRowTrailing
        jumpable={jumpable}
        currentlyOpen={currentlyOpen}
        expandable={!jumpable && canToggle}
      />
    </>
  );

  return (
    <div className="tec-run-group">
      <div className="tec-run-row-shell">
        {interactive ? (
          <button
            type="button"
            className={rowClasses}
            aria-expanded={jumpable ? undefined : expanded}
            onClick={() => (jumpable ? onOpenRun(run) : props.onToggle())}
          >
            {inner}
          </button>
        ) : (
          <div className={rowClasses}>{inner}</div>
        )}
        {stale && props.onPingRun && (
          <PingRunButton
            runId={run.runId}
            label={run.label}
            onPingRun={props.onPingRun}
          />
        )}
      </div>
      <RunTimelineFold run={run} visible={hasTimeline} open={showTimeline} />
    </div>
  );
}

function ActionTrigger(props: {
  readonly item: StatusPillModel;
  readonly onStatusAction: (action: StatusPillAction) => void;
}): ReactElement | null {
  const { item, onStatusAction } = props;
  if (!item.actionLabel || !item.action) return null;
  const action = item.action;
  const primary = item.actionTone === "accent" && item.tone === "danger";
  return (
    <button
      type="button"
      className={resolveChipClass(item.tone, {
        primary,
        actionTone: item.actionTone,
      })}
      onClick={() => onStatusAction(action)}
    >
      {item.actionLabel}
    </button>
  );
}

export function StatusActionButtons(props: {
  readonly item: StatusPillModel;
  readonly onStatusAction: (action: StatusPillAction) => void;
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const { item, onStatusAction, onDismissWake, onRetryWake, onCopyFallback } =
    props;
  const dismissKey = onDismissWake ? item.dismissKey : undefined;
  return (
    <>
      {item.retryTarget && (
        <RetryChip
          target={item.retryTarget}
          tone={item.tone}
          onRetryWake={onRetryWake}
        />
      )}
      {item.copyText && (
        <CopyChip
          text={item.copyText}
          label={item.copyLabel ?? "Copy"}
          tone={item.tone}
          primary={item.tone === "danger"}
          onFallback={item.copyFallback ? onCopyFallback : undefined}
        />
      )}
      <ActionTrigger item={item} onStatusAction={onStatusAction} />
      {dismissKey && onDismissWake && (
        <button
          type="button"
          className="tec-ic-btn"
          aria-label="Dismiss notice"
          onClick={() => onDismissWake(dismissKey)}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </>
  );
}

export function OfflineDrawerBody(props: {
  readonly copyText?: string;
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  return (
    <div className="tec-offline-body">
      <p className="tec-drawer-empty">
        Copy your notes to hand off to an agent.
      </p>
      {props.copyText && (
        <div className="tec-drawer-ft">
          <CopyChip
            text={props.copyText}
            label="Copy for agent"
            tone="danger"
            primary
            onFallback={props.onCopyFallback}
          />
        </div>
      )}
    </div>
  );
}

export function ShelfRow(props: {
  readonly item: StatusPillModel;
  readonly onStatusAction: (action: StatusPillAction) => void;
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const { item } = props;
  return (
    <div className="tec-shelf" data-tone={item.tone}>
      <div className="tec-left">
        <span
          className={item.busy ? "tec-dot is-busy" : "tec-dot"}
          data-tone={item.tone}
          aria-hidden="true"
        />
        <span className="tec-shelf-title">{item.text}</span>
      </div>
      <div className="tec-actions">
        <StatusActionButtons
          item={item}
          onStatusAction={props.onStatusAction}
          onDismissWake={props.onDismissWake}
          onRetryWake={props.onRetryWake}
          onCopyFallback={props.onCopyFallback}
        />
      </div>
    </div>
  );
}

function stripTrailingArrow(label: string): string {
  return label.replace(/\s*↗\s*$/, "").trim();
}

export function FoldShelf<T>(props: {
  readonly value: T | null;
  readonly render: (value: T) => ReactElement;
}): ReactElement | null {
  const { value, render } = props;
  const [cached, setCached] = useState<T | null>(value);
  const [entered, setEntered] = useState<boolean>(value !== null);

  if (value !== null && value !== cached) {
    const wasHidden = cached === null;
    setCached(value);
    if (wasHidden) setEntered(prefersReducedMotion());
  }

  const isEntering = value !== null && !entered;
  const isExiting = value === null && cached !== null;

  useEffect(() => {
    if (isEntering) {
      const raf = window.requestAnimationFrame(() => setEntered(true));
      return (): void => window.cancelAnimationFrame(raf);
    }
    if (!isExiting) return undefined;
    const delay = prefersReducedMotion() ? 0 : SHELF_FOLD_MS;
    const timer = window.setTimeout(() => {
      setCached(null);
      setEntered(false);
    }, delay);
    return (): void => window.clearTimeout(timer);
  }, [isEntering, isExiting]);

  if (cached === null) return null;
  const open = value !== null && entered;
  return (
    <div
      className="tec-fold-shelf"
      data-open={open ? "true" : "false"}
      aria-hidden={!open}
    >
      <div className="tec-fold-shelf-inner">{render(cached)}</div>
    </div>
  );
}

export function PastRevisionShelf(props: {
  readonly info: PastRevisionConsoleInfo;
  readonly solo?: boolean;
  readonly onStatusAction: (action: StatusPillAction) => void;
}): ReactElement {
  const { info, solo, onStatusAction } = props;
  return (
    <div
      className={solo ? "tec-shelf is-solo" : "tec-shelf"}
      data-tone="warn"
      data-past-revision="true"
    >
      <div className="tec-left tec-rev-left">
        <span className="tec-dot" data-tone="warn" aria-hidden="true" />
        <div className="tec-rev-stepper">
          <button
            type="button"
            className="tec-rev-step"
            aria-label="Older version"
            disabled={!info.prevHref}
            onClick={() =>
              info.prevHref &&
              onStatusAction({ kind: "navigate_href", href: info.prevHref })
            }
          >
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
          <span className="tec-rev-label">
            v{info.currentRevision} of {info.latestRevision}
          </span>
          <button
            type="button"
            className="tec-rev-step"
            aria-label="Newer version"
            disabled={!info.nextHref}
            onClick={() =>
              info.nextHref &&
              onStatusAction({ kind: "navigate_href", href: info.nextHref })
            }
          >
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
        <span className="tec-rev-ro">· Read only</span>
      </div>
      <div className="tec-actions">
        <button
          type="button"
          className="tec-chip is-warn tec-rev-latest"
          aria-label={`Open latest v${info.latestRevision}`}
          onClick={() =>
            onStatusAction({ kind: "navigate_href", href: info.latestHref })
          }
        >
          <span>v{info.latestRevision}</span>
          <ArrowUpRight size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function SecondaryReplyShelf(props: {
  readonly label: string;
  readonly action: StatusPillAction;
  readonly onStatusAction: (action: StatusPillAction) => void;
  readonly onDismiss?: () => void;
}): ReactElement {
  const cleanLabel = stripTrailingArrow(props.label);
  return (
    <div className="tec-shelf" data-tone="accent" data-reply-shelf="true">
      <div className="tec-left">
        <span className="tec-dot" data-tone="accent" aria-hidden="true" />
        <span className="tec-shelf-title">Agent replied</span>
      </div>
      <div className="tec-actions">
        <div className="tec-fused-pill" data-tone="accent">
          <button
            type="button"
            className="tec-fused-main"
            onClick={() => props.onStatusAction(props.action)}
          >
            <span>{cleanLabel}</span>
            <ArrowUpRight size={12} aria-hidden="true" />
          </button>
          {props.onDismiss && (
            <>
              <span className="tec-fused-sep" aria-hidden="true" />
              <button
                type="button"
                className="tec-fused-close"
                aria-label="Dismiss reply notice"
                onClick={props.onDismiss}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export interface ReplyShelfData {
  readonly key: string;
  readonly label: string;
  readonly action: StatusPillAction;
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

export function ConsoleShelves(props: {
  readonly status: StatusPillModel | null;
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly replyShelf: ReplyShelfData | null;
  readonly onDismissReply: (key: string) => void;
  readonly onStatusAction: (action: StatusPillAction) => void;
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const extraStates = props.status?.extraStates ?? [];
  const soloPast = props.status === null;
  return (
    <>
      <FoldShelf
        value={props.pastRevision}
        render={(info) => (
          <PastRevisionShelf
            info={info}
            solo={soloPast}
            onStatusAction={props.onStatusAction}
          />
        )}
      />
      <FoldShelf
        value={props.replyShelf}
        render={(reply) => (
          <SecondaryReplyShelf
            label={reply.label}
            action={reply.action}
            onStatusAction={props.onStatusAction}
            onDismiss={() => props.onDismissReply(reply.key)}
          />
        )}
      />
      {extraStates.map((item) => (
        <ShelfRow
          key={item.dismissKey ?? `${item.tone}:${item.text}`}
          item={item}
          onStatusAction={props.onStatusAction}
          onDismissWake={props.onDismissWake}
          onRetryWake={props.onRetryWake}
          onCopyFallback={props.onCopyFallback}
        />
      ))}
    </>
  );
}

export function CopyFallbackPanel(props: {
  readonly text: string;
  readonly onClose: () => void;
}): ReactElement {
  return (
    <section className="tec-drawer" aria-label="Copy fallback">
      <div className="tec-offline-body">
        <p className="tec-drawer-empty">
          Clipboard access is unavailable on this origin. Select and copy:
        </p>
        <textarea
          readOnly
          rows={3}
          className="tec-copy-fallback-area"
          value={props.text}
          onFocus={(ev) => ev.currentTarget.select()}
        />
        <div className="tec-drawer-ft">
          <button type="button" className="tec-chip" onClick={props.onClose}>
            Close
          </button>
        </div>
      </div>
    </section>
  );
}
