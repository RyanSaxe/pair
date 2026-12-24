/**
 * Subcomponents for the Unified Top-Edge Console: action chips, run drawer rows
 * and timelines, attached hairline shelves, and offline/copy fallback panels.
 */
import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  BellRing,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  X,
} from "lucide-react";
import type {
  DeliveryReceipt,
  LiveRunStep,
} from "@ryansaxe/pair-protocol/overlay-types";
import { useFoldPresence } from "../hooks/usePresencePhase.ts";
import { CopyActionButton } from "./OverlayControls.tsx";
import type { PastRevisionConsoleInfo } from "../overlayPresentation.ts";
import {
  formatUpdatedAgo,
  isRunCurrentlyOpen,
  isRunJumpable,
  resolveChipClass,
  resolveRunFreshness,
  type CalmRunSummary,
  type ReplyShelfData,
  type RunFreshness,
} from "../state/consoleModel.ts";
import type {
  StatusPillAction,
  StatusPillTone,
  StatusShelfItem,
} from "../state/status.ts";
import type { WakeRetryRequest } from "../transport.ts";

const PING_CONFIRM_MS = 2500;
const SHELF_FOLD_MS = 190;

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
  return (
    <CopyActionButton
      text={props.text}
      label={props.label}
      className={resolveChipClass(props.tone, { primary: props.primary })}
      iconSize={12}
      showIdleIcon
      onFallback={props.onFallback}
    />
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
  readonly busy?: boolean;
  readonly tone: StatusPillTone;
}): ReactElement | null {
  if (props.busy) return null;
  return <span className="tec-dot" data-tone={props.tone} aria-hidden="true" />;
}

function RunTimeline(props: { readonly run: CalmRunSummary }): ReactElement {
  const { run } = props;
  return (
    <ol className="tec-tl" aria-label={`${run.label} steps`}>
      {run.recentSteps.map((step, idx) => {
        const key = `${step.at}:${step.text}`;
        const state = resolveStepState(
          step,
          idx === run.recentSteps.length - 1,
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
      () => setPhase("idle"),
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

function RunRowCopy(props: {
  readonly run: CalmRunSummary;
  readonly freshness: RunFreshness;
  readonly nowMs?: number;
  readonly showTimeline: boolean;
}): ReactElement {
  const { run, freshness, nowMs, showTimeline } = props;
  const updatedLabel =
    run.state === "running" ? formatUpdatedAgo(run.updatedAt, nowMs) : "";
  const showStep = Boolean(run.currentStep && !showTimeline);
  return (
    <span className="tec-run-copy">
      <span className="tec-run-head">
        <span className="tec-run-title">{run.label}</span>
        <span className="tec-run-time">{run.elapsed.text}</span>
      </span>
      {(updatedLabel || showStep) && (
        <span className="tec-run-sub">
          {updatedLabel && (
            <span className="tec-run-fresh" data-freshness={freshness}>
              {updatedLabel}
            </span>
          )}
          {updatedLabel && showStep && (
            <span className="tec-run-sub-sep" aria-hidden="true">
              ·
            </span>
          )}
          {showStep && (
            <span className="tec-run-sub-text">{run.currentStep}</span>
          )}
        </span>
      )}
    </span>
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

function buildRunRowClasses(opts: {
  readonly jumpable: boolean;
  readonly done: boolean;
  readonly interactive: boolean;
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

function RunRowButton(props: {
  readonly run: CalmRunSummary;
  readonly interactive: boolean;
  readonly jumpable: boolean;
  readonly expanded: boolean;
  readonly rowClasses: string;
  readonly inner: ReactElement;
  readonly onToggle: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
}): ReactElement {
  if (!props.interactive) {
    return <div className={props.rowClasses}>{props.inner}</div>;
  }
  return (
    <button
      type="button"
      className={props.rowClasses}
      aria-expanded={props.jumpable ? undefined : props.expanded}
      onClick={() =>
        props.jumpable ? props.onOpenRun(props.run) : props.onToggle()
      }
    >
      {props.inner}
    </button>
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
  const { run, expanded, canToggle, openThreadId } = props;
  const jumpable = isRunJumpable(run, openThreadId);
  const currentlyOpen = isRunCurrentlyOpen(run, openThreadId);
  const interactive = jumpable || canToggle;
  const hasTimeline = !jumpable && run.recentSteps.length > 0;
  const showTimeline = hasTimeline && expanded;
  const freshness = resolveRunFreshness(
    run,
    props.staleRunMinutes ?? 0,
    props.nowMs,
  );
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
      <RunRowCopy
        run={run}
        freshness={freshness}
        nowMs={props.nowMs}
        showTimeline={showTimeline}
      />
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
        <RunRowButton
          run={run}
          interactive={interactive}
          jumpable={jumpable}
          expanded={expanded}
          rowClasses={rowClasses}
          inner={inner}
          onToggle={props.onToggle}
          onOpenRun={props.onOpenRun}
        />
        {freshness === "stale" && props.onPingRun && (
          <PingRunButton
            runId={run.runId}
            label={run.label}
            onPingRun={props.onPingRun}
          />
        )}
      </div>
      {hasTimeline && (
        <div
          className="tec-timeline-fold"
          data-open={showTimeline ? "true" : "false"}
          aria-hidden={!showTimeline}
        >
          <div className="tec-timeline-fold-inner">
            <RunTimeline run={run} />
          </div>
        </div>
      )}
    </div>
  );
}

function ActionButton(props: {
  readonly item: StatusShelfItem;
  readonly onStatusAction: (action: StatusPillAction) => void;
}): ReactElement | null {
  const { item, onStatusAction } = props;
  if (!item.actionLabel || !item.action) return null;
  const action = item.action;
  return (
    <button
      type="button"
      className={resolveChipClass(item.tone, {
        primary: item.actionTone === "accent" && item.tone === "danger",
        actionTone: item.actionTone,
      })}
      onClick={() => onStatusAction(action)}
    >
      {item.actionLabel}
    </button>
  );
}

export function StatusActionButtons(props: {
  readonly item: StatusShelfItem;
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
      <ActionButton item={item} onStatusAction={onStatusAction} />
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

export function FoldShelf<T>(props: {
  readonly value: T | null;
  readonly animateOnMount?: boolean;
  readonly onExited?: () => void;
  readonly render: (value: T) => ReactElement;
}): ReactElement | null {
  const { mounted, open, value } = useFoldPresence(props.value, SHELF_FOLD_MS, {
    animateOnMount: props.animateOnMount,
    onExited: props.onExited,
  });
  if (!mounted || value === null) return null;
  return (
    <div
      className="tec-fold-shelf"
      data-open={open ? "true" : "false"}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
    >
      <div className="tec-fold-shelf-inner">{props.render(value)}</div>
    </div>
  );
}

function ShelfRow(props: {
  readonly item: StatusShelfItem;
  readonly onStatusAction: (action: StatusPillAction) => void;
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const { item } = props;
  const drainMs = item.drainDurationMs;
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
      {drainMs !== undefined && drainMs > 0 && (
        <div className="tec-rail is-draining is-active" aria-hidden="true">
          <div
            key={`${item.tone}:${item.text}:${drainMs}`}
            className="tec-fill is-draining"
            data-tone={item.tone}
            style={{ animationDuration: `${drainMs}ms` }}
          />
        </div>
      )}
    </div>
  );
}

function PastRevisionShelf(props: {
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

function SecondaryReplyShelf(props: {
  readonly reply: ReplyShelfData;
  readonly onStatusAction: (action: StatusPillAction) => void;
  readonly onDismiss: () => void;
}): ReactElement {
  const cleanLabel = props.reply.label.replace(/\s*↗\s*$/, "").trim();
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
            onClick={() => props.onStatusAction(props.reply.action)}
          >
            <span>{cleanLabel}</span>
            <ArrowUpRight size={12} aria-hidden="true" />
          </button>
          <span className="tec-fused-sep" aria-hidden="true" />
          <button
            type="button"
            className="tec-fused-close"
            aria-label="Dismiss reply notice"
            onClick={props.onDismiss}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

interface TrackedShelfSlot {
  readonly key: string;
  readonly animateOnMount: boolean;
}

function shelfItemKey(item: StatusShelfItem): string {
  return item.dismissKey ?? `${item.tone}:${item.text}`;
}

function mergeTrackedShelfSlots(
  prev: readonly TrackedShelfSlot[],
  shelves: readonly StatusShelfItem[],
): readonly TrackedShelfSlot[] | null {
  const existing = new Set(prev.map((slot) => slot.key));
  const additions: TrackedShelfSlot[] = [];
  for (const item of shelves) {
    const key = shelfItemKey(item);
    if (!existing.has(key)) {
      existing.add(key);
      additions.push({ key, animateOnMount: true });
    }
  }
  if (additions.length === 0) return null;
  return [...prev, ...additions];
}

export function ConsoleShelves(props: {
  readonly hasPrimary: boolean;
  readonly shelves: readonly StatusShelfItem[];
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
  const [shelfSlots, setShelfSlots] = useState<readonly TrackedShelfSlot[]>(
    () =>
      props.shelves.map((item) => ({
        key: shelfItemKey(item),
        animateOnMount: false,
      })),
  );
  const mergedSlots = mergeTrackedShelfSlots(shelfSlots, props.shelves);
  if (mergedSlots !== null) setShelfSlots(mergedSlots);
  const activeSlots = mergedSlots ?? shelfSlots;
  const activeByKey = new Map(
    props.shelves.map((item) => [shelfItemKey(item), item]),
  );
  const pruneShelfSlot = (key: string): void => {
    setShelfSlots((prev) => prev.filter((slot) => slot.key !== key));
  };

  return (
    <>
      <FoldShelf
        value={props.pastRevision}
        render={(info) => (
          <PastRevisionShelf
            info={info}
            solo={!props.hasPrimary}
            onStatusAction={props.onStatusAction}
          />
        )}
      />
      <FoldShelf
        value={props.replyShelf}
        render={(reply) => (
          <SecondaryReplyShelf
            reply={reply}
            onStatusAction={props.onStatusAction}
            onDismiss={() => props.onDismissReply(reply.key)}
          />
        )}
      />
      {activeSlots.map((slot) => (
        <FoldShelf
          key={slot.key}
          value={activeByKey.get(slot.key) ?? null}
          animateOnMount={slot.animateOnMount}
          onExited={() => pruneShelfSlot(slot.key)}
          render={(item) => (
            <ShelfRow
              item={item}
              onStatusAction={props.onStatusAction}
              onDismissWake={props.onDismissWake}
              onRetryWake={props.onRetryWake}
              onCopyFallback={props.onCopyFallback}
            />
          )}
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
