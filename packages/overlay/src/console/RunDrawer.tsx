/**
 * Expandable run list, step timelines, attached hairline shelves, smooth
 * FoldShelf wrapper, action chips, and copy-fallback panel for TopEdgeConsole.
 */
import type { ReactElement } from "react";
import { useState } from "react";
import {
  AlertCircle,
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
import { CopyActionButton } from "../components/OverlayControls.tsx";
import { useFoldPresence } from "../hooks/surfaceMotion.ts";
import {
  usePingRun,
  useTrackedShelfSlots,
} from "../hooks/useConsoleLifecycle.ts";
import { formatUpdatedAgo } from "../state/timeFormat.ts";
import type { PastRevisionConsoleInfo } from "../store/presentation.ts";
import type { WakeRetryRequest } from "../transport.ts";
import {
  isRunCurrentlyOpen,
  isRunJumpable,
  resolveChipClass,
  resolveRunFreshness,
  type ReplyShelfData,
} from "./consoleMachine.ts";
import type {
  CalmRunSummary,
  StatusPillAction,
  StatusPillModel,
  StatusPillTone,
  StatusShelfItem,
} from "./statusModel.ts";

const SHELF_FOLD_MS = 190;

export interface ConsoleItemActions {
  readonly onStatusAction: (action: StatusPillAction) => void;
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
  readonly onCopyFallback: (text: string) => void;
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

export function StatusPips(props: {
  readonly busy?: boolean;
  readonly tone: StatusPillTone;
}): ReactElement | null {
  if (props.busy) return null;
  return <span className="tec-dot" data-tone={props.tone} aria-hidden="true" />;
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

function RetryChip(props: {
  readonly target: WakeRetryRequest;
  readonly tone: StatusPillTone;
  readonly onRetryWake: ConsoleItemActions["onRetryWake"];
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

function ActionChip(props: {
  readonly item: StatusShelfItem;
  readonly onStatusAction: ConsoleItemActions["onStatusAction"];
}): ReactElement | null {
  const { item, onStatusAction } = props;
  if (!item.actionLabel || !item.action) return null;
  const { action } = item;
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
  readonly actions: ConsoleItemActions;
}): ReactElement {
  const { item, actions } = props;
  const dismissKey = actions.onDismissWake ? item.dismissKey : undefined;
  return (
    <>
      {item.retryTarget && (
        <RetryChip
          target={item.retryTarget}
          tone={item.tone}
          onRetryWake={actions.onRetryWake}
        />
      )}
      {item.copyText && (
        <CopyActionButton
          text={item.copyText}
          label={item.copyLabel ?? "Copy"}
          className={resolveChipClass(item.tone, {
            primary: item.tone === "danger",
          })}
          iconSize={12}
          showIdleIcon
          onFallback={item.copyFallback ? actions.onCopyFallback : undefined}
        />
      )}
      <ActionChip item={item} onStatusAction={actions.onStatusAction} />
      {dismissKey && actions.onDismissWake && (
        <button
          type="button"
          className="tec-ic-btn"
          aria-label="Dismiss notice"
          onClick={() => actions.onDismissWake?.(dismissKey)}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </>
  );
}

function resolvePingButtonCopy(
  phase: "idle" | "sending" | "pinged" | "error",
  label: string,
  errorMessage: string | null,
): { readonly ariaLabel: string; readonly title: string } {
  if (phase === "pinged") {
    return { ariaLabel: `Pinged ${label}`, title: "Pinged agent" };
  }
  if (phase === "error") {
    return {
      ariaLabel: errorMessage
        ? `Could not ping ${label}: ${errorMessage}`
        : `Could not ping ${label}`,
      title: errorMessage ?? "Could not ping agent",
    };
  }
  return { ariaLabel: `Quietly ping ${label}`, title: "Quietly ping agent" };
}

function PingRunButton(props: {
  readonly runId: string;
  readonly label: string;
  readonly phase: "idle" | "sending" | "pinged" | "error";
  readonly errorMessage: string | null;
  readonly trigger: (event: { stopPropagation: () => void }) => void;
}): ReactElement {
  const { phase } = props;
  const pinged = phase === "pinged";
  const failed = phase === "error";
  const copy = resolvePingButtonCopy(phase, props.label, props.errorMessage);
  let content: ReactElement;
  if (pinged) {
    content = (
      <>
        <Check size={12} aria-hidden="true" />
        <span>Pinged</span>
      </>
    );
  } else if (failed) {
    content = (
      <>
        <AlertCircle size={12} aria-hidden="true" />
        <span>Failed</span>
      </>
    );
  } else {
    content = <BellRing size={13} aria-hidden="true" />;
  }
  return (
    <button
      type="button"
      className="tec-ping-btn"
      data-ping-run={props.runId}
      data-pinged={pinged ? "true" : undefined}
      data-ping-error={failed ? "true" : undefined}
      disabled={phase === "sending"}
      aria-label={copy.ariaLabel}
      title={copy.title}
      onClick={props.trigger}
    >
      {content}
    </button>
  );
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

function RunRowBody(props: {
  readonly run: CalmRunSummary;
  readonly freshness: "fresh" | "aging" | "stale";
  readonly nowMs: number;
  readonly showTimeline: boolean;
  readonly jumpable: boolean;
  readonly currentlyOpen: boolean;
  readonly canToggle: boolean;
}): ReactElement {
  const { run, freshness, nowMs, showTimeline, jumpable } = props;
  const updatedLabel =
    run.state === "running" ? formatUpdatedAgo(run.updatedAt, nowMs) : "";
  const showStep = Boolean(run.currentStep && !showTimeline);
  return (
    <>
      <span className="tec-run-glyph" aria-hidden="true">
        <RunStateGlyph state={run.state} />
      </span>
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
      <RunRowTrailing
        jumpable={jumpable}
        currentlyOpen={props.currentlyOpen}
        expandable={!jumpable && props.canToggle}
      />
    </>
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

function RunRowContent(props: {
  readonly interactive: boolean;
  readonly rowClasses: string;
  readonly jumpable: boolean;
  readonly expanded: boolean;
  readonly onActivate: () => void;
  readonly body: ReactElement;
}): ReactElement {
  if (!props.interactive) {
    return <div className={props.rowClasses}>{props.body}</div>;
  }
  return (
    <button
      type="button"
      className={props.rowClasses}
      aria-expanded={props.jumpable ? undefined : props.expanded}
      onClick={props.onActivate}
    >
      {props.body}
    </button>
  );
}

function RunRow(props: {
  readonly run: CalmRunSummary;
  readonly expanded: boolean;
  readonly canToggle: boolean;
  readonly openThreadId?: string | null;
  readonly staleRunMinutes: number;
  readonly nowMs: number;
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
    props.staleRunMinutes,
    props.nowMs,
  );
  const ping = usePingRun(run.runId, props.onPingRun);
  const rowClasses = buildRunRowClasses({
    jumpable,
    done: run.state === "done",
    interactive,
  });
  const showPing = freshness === "stale" && Boolean(props.onPingRun);
  const pingError = ping.phase === "error" ? ping.errorMessage : null;
  return (
    <div className="tec-run-group">
      <div className="tec-run-row-shell">
        <RunRowContent
          interactive={interactive}
          rowClasses={rowClasses}
          jumpable={jumpable}
          expanded={expanded}
          onActivate={() =>
            jumpable ? props.onOpenRun(run) : props.onToggle()
          }
          body={
            <RunRowBody
              run={run}
              freshness={freshness}
              nowMs={props.nowMs}
              showTimeline={showTimeline}
              jumpable={jumpable}
              currentlyOpen={currentlyOpen}
              canToggle={canToggle}
            />
          }
        />
        {showPing && (
          <PingRunButton
            runId={run.runId}
            label={run.label}
            phase={ping.phase}
            errorMessage={ping.errorMessage}
            trigger={ping.trigger}
          />
        )}
      </div>
      {pingError && (
        <div className="inline-error" role="alert">
          <span>{pingError}</span>
        </div>
      )}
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

function OfflineDrawerBody(props: {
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
          <CopyActionButton
            text={props.copyText}
            label="Copy for agent"
            className={resolveChipClass("danger", { primary: true })}
            iconSize={12}
            showIdleIcon
            onFallback={props.onCopyFallback}
          />
        </div>
      )}
    </div>
  );
}

export function RunDrawer(props: {
  readonly status: StatusPillModel;
  readonly expandedRunId: string | null | undefined;
  readonly showEarlier: boolean;
  readonly openThreadId?: string | null;
  readonly staleRunMinutes: number;
  readonly nowMs: number;
  readonly onToggleRun: (runId: string, activeRunId: string | null) => void;
  readonly onToggleEarlier: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onPingRun?: (runId: string) => Promise<void> | void;
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const runs = props.status.runs ?? [];
  const active = runs.filter((r) => r.state !== "done");
  const done = runs.filter((r) => r.state === "done");
  const primary = active.length > 0 ? active : done;
  const earlier = active.length > 0 ? done : [];
  const activeRunId =
    props.expandedRunId === undefined
      ? (primary[0]?.runId ?? null)
      : props.expandedRunId;

  const renderRow = (run: CalmRunSummary, solo: boolean): ReactElement => (
    <RunRow
      key={run.runId}
      run={run}
      expanded={solo || activeRunId === run.runId}
      canToggle={!solo}
      openThreadId={props.openThreadId}
      staleRunMinutes={props.staleRunMinutes}
      nowMs={props.nowMs}
      onToggle={() =>
        solo ? undefined : props.onToggleRun(run.runId, activeRunId)
      }
      onOpenRun={props.onOpenRun}
      onPingRun={props.onPingRun}
    />
  );

  return (
    <section className="tec-drawer" aria-label="Agent activity">
      {props.status.drawerOfflineHandoff ? (
        <OfflineDrawerBody
          copyText={props.status.copyText}
          onCopyFallback={props.onCopyFallback}
        />
      ) : (
        primary.map((run) => renderRow(run, primary.length === 1))
      )}
      {earlier.length > 0 && (
        <div className="tec-earlier">
          <button
            type="button"
            className="tec-earlier-btn"
            aria-expanded={props.showEarlier}
            onClick={props.onToggleEarlier}
          >
            <span>Earlier · {earlier.length}</span>
            <ChevronDown size={13} aria-hidden="true" />
          </button>
          <FoldShelf
            value={props.showEarlier ? earlier : null}
            render={(rows) => <>{rows.map((run) => renderRow(run, false))}</>}
          />
        </div>
      )}
    </section>
  );
}

function ShelfRow(props: {
  readonly item: StatusShelfItem;
  readonly actions: ConsoleItemActions;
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
        <StatusActionButtons item={item} actions={props.actions} />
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
  readonly onStatusAction: ConsoleItemActions["onStatusAction"];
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
  readonly onStatusAction: ConsoleItemActions["onStatusAction"];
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

export function ConsoleShelves(props: {
  readonly hasPrimary: boolean;
  readonly shelves: readonly StatusShelfItem[];
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly replyShelf: ReplyShelfData | null;
  readonly onDismissReply: (key: string) => void;
  readonly actions: ConsoleItemActions;
}): ReactElement {
  const { slots, activeByKey, prune } = useTrackedShelfSlots(props.shelves);
  return (
    <>
      <FoldShelf
        value={props.pastRevision}
        render={(info) => (
          <PastRevisionShelf
            info={info}
            solo={!props.hasPrimary}
            onStatusAction={props.actions.onStatusAction}
          />
        )}
      />
      <FoldShelf
        value={props.replyShelf}
        render={(reply) => (
          <SecondaryReplyShelf
            reply={reply}
            onStatusAction={props.actions.onStatusAction}
            onDismiss={() => props.onDismissReply(reply.key)}
          />
        )}
      />
      {slots.map((slot) => (
        <FoldShelf
          key={slot.key}
          value={activeByKey.get(slot.key) ?? null}
          animateOnMount={slot.animateOnMount}
          onExited={() => prune(slot.key)}
          render={(item) => <ShelfRow item={item} actions={props.actions} />}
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
