/**
 * Unified Top-Edge Console pinned to the live visualViewport top edge.
 * Renders live agent runs (with expandable run list and step timelines),
 * attached hairline shelves (thread reply jump, past round/revision read-only
 * notice, stacked alerts), offline reconnect/copy fallback, delete undo drain,
 * and 22px ceiling retraction using one uniform button and icon grammar.
 */
import type { ReactElement } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  ArrowUpToLine,
  Check,
  ChevronDown,
  Copy,
  X,
} from "lucide-react";
import type {
  DeliveryReceipt,
  LiveRunStep,
} from "@ryansaxe/pair-protocol/overlay-types";
import { copyTextSafely } from "../clipboard.ts";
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
const PIP_TONES: readonly StatusPillTone[] = ["accent", "ok", "warn"];

export interface TopEdgeConsoleProps {
  readonly status: StatusPillModel | null;
  readonly hidden?: boolean;
  readonly onStatusAction: (action: StatusPillAction) => void;
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}

function isRunNavigable(run: CalmRunSummary): boolean {
  return Boolean(
    run.threadId || extractThreadIdFromRunId(run.runId) || run.href,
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

function resolveButtonClass(tone: StatusPillTone, primary?: boolean): string {
  if (tone === "danger" && primary) return "tec-btn is-danger";
  if (primary) return "tec-btn is-primary";
  return "tec-btn";
}

function CopyButton(props: {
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
      className={resolveButtonClass(props.tone, props.primary)}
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

function RetryButton(props: {
  readonly target: WakeRetryRequest;
  readonly tone: StatusPillTone;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
}): ReactElement {
  const [retrying, setRetrying] = useState(false);
  return (
    <button
      type="button"
      className={resolveButtonClass(props.tone, true)}
      disabled={retrying}
      onClick={() => {
        if (retrying) return;
        setRetrying(true);
        void Promise.resolve(props.onRetryWake(props.target))
          .catch(() => undefined)
          .finally(() => setRetrying(false));
      }}
    >
      {retrying ? "Retrying…" : "Retry"}
    </button>
  );
}

function StatusPips(props: { readonly status: StatusPillModel }): ReactElement {
  const runs = props.status.runs ?? [];
  const active = runs.filter((r) => r.state === "running");
  if (active.length > 1) {
    const shown = active.slice(0, 3);
    return (
      <span className="tec-pips" aria-hidden="true">
        {shown.map((run, idx) => (
          <span
            key={run.runId}
            className="tec-dot is-busy"
            data-tone={PIP_TONES[idx] ?? "accent"}
          />
        ))}
      </span>
    );
  }
  return (
    <span
      className={props.status.busy ? "tec-dot is-busy" : "tec-dot"}
      data-tone={props.status.tone}
      aria-hidden="true"
    />
  );
}

function RunTimeline(props: { readonly run: CalmRunSummary }): ReactElement {
  const { run } = props;
  const steps: readonly LiveRunStep[] =
    run.recentSteps.length > 0
      ? run.recentSteps
      : [{ text: run.currentStep, at: run.updatedAt, status: run.state }];
  return (
    <ol className="tec-tl">
      {steps.map((step, idx) => {
        const isLast = idx === steps.length - 1;
        const st = resolveStepState(step, isLast, run.state);
        return (
          <li
            key={`${run.runId}:${step.at}:${step.text}`}
            className="tec-tl-item"
            data-state={st}
          >
            <time className="tec-tl-time">{formatStepClock(step.at)}</time>
            <span className="tec-tl-text">{step.text}</span>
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
        <Check size={12} strokeWidth={2.6} />
      </span>
    );
  }
  return (
    <span
      className={props.state === "running" ? "tec-dot is-busy" : "tec-dot"}
      data-tone={props.state === "error" ? "danger" : "accent"}
      aria-hidden="true"
    />
  );
}

function RunRow(props: {
  readonly run: CalmRunSummary;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
}): ReactElement {
  const { run, expanded, onOpenRun } = props;
  const navigable = isRunNavigable(run);
  const showStepPreview = Boolean(run.currentStep && (!expanded || navigable));
  return (
    <div className="tec-run-group">
      <div className="tec-run-row">
        <button
          type="button"
          className="tec-run-btn"
          aria-expanded={navigable ? undefined : expanded}
          onClick={() => {
            if (navigable) onOpenRun(run);
            else props.onToggle();
          }}
        >
          <RunStateGlyph state={run.state} />
          <span className="tec-title">{run.label}</span>
          {showStepPreview && (
            <span className="tec-sub">{run.currentStep}</span>
          )}
          <span className="tec-time">{run.elapsed.text}</span>
        </button>
        {navigable && (
          <button
            type="button"
            className="tec-btn"
            onClick={() => onOpenRun(run)}
          >
            <span>Jump</span>
            <ArrowUpRight size={12} aria-hidden="true" />
          </button>
        )}
      </div>
      {!navigable && expanded && <RunTimeline run={run} />}
    </div>
  );
}

function OfflineDrawerBody(props: {
  readonly copyText?: string;
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  return (
    <>
      <p className="tec-drawer-empty">
        No live agent is connected. Your comments stay saved as drafts until an
        agent reconnects or you paste a handoff.
      </p>
      {props.copyText && (
        <div className="tec-drawer-ft">
          <CopyButton
            text={props.copyText}
            label="Copy for agent"
            tone="danger"
            primary
            onFallback={props.onCopyFallback}
          />
        </div>
      )}
    </>
  );
}

function PrimaryRunsBody(props: {
  readonly runs: readonly CalmRunSummary[];
  readonly expandedId: string | null;
  readonly onToggle: (id: string) => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
}): ReactElement {
  const { runs, expandedId, onToggle, onOpenRun } = props;
  if (runs.length === 1 && runs[0]) {
    return (
      <RunRow
        run={runs[0]}
        expanded
        onToggle={() => undefined}
        onOpenRun={onOpenRun}
      />
    );
  }
  return (
    <>
      {runs.map((run) => (
        <RunRow
          key={run.runId}
          run={run}
          expanded={expandedId === run.runId}
          onToggle={() => onToggle(run.runId)}
          onOpenRun={onOpenRun}
        />
      ))}
    </>
  );
}

function RunDrawer(props: {
  readonly status: StatusPillModel;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const runs = props.status.runs ?? [];
  const active = runs.filter((r) => r.state !== "done");
  const done = runs.filter((r) => r.state === "done");
  const primary = active.length > 0 ? active : done;
  const earlier = active.length > 0 ? done : [];
  const [expandedId, setExpandedId] = useState<string | null>(
    () => primary[0]?.runId ?? null,
  );
  const [showEarlier, setShowEarlier] = useState(false);

  const toggle = (id: string): void => {
    setExpandedId((prev) => (prev === id ? null : id));
  };

  return (
    <section className="tec-drawer" aria-label="Agent activity">
      {props.status.drawerOfflineHandoff ? (
        <OfflineDrawerBody
          copyText={props.status.copyText}
          onCopyFallback={props.onCopyFallback}
        />
      ) : (
        <PrimaryRunsBody
          runs={primary}
          expandedId={expandedId}
          onToggle={toggle}
          onOpenRun={props.onOpenRun}
        />
      )}
      {earlier.length > 0 && (
        <>
          <button
            type="button"
            className="tec-earlier-btn"
            aria-expanded={showEarlier}
            onClick={() => setShowEarlier((prev) => !prev)}
          >
            <span>Earlier ({earlier.length})</span>
            <ChevronDown size={12} aria-hidden="true" />
          </button>
          {showEarlier &&
            earlier.map((run) => (
              <RunRow
                key={run.runId}
                run={run}
                expanded={expandedId === run.runId}
                onToggle={() => toggle(run.runId)}
                onOpenRun={props.onOpenRun}
              />
            ))}
        </>
      )}
    </section>
  );
}

function ActionTrigger(props: {
  readonly item: StatusPillModel;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
}): ReactElement | null {
  const { item, onStatusAction } = props;
  if (!item.actionLabel || !item.action) return null;
  const action = item.action;
  const isPrimary = item.actionTone === "accent" && item.tone === "danger";
  return (
    <button
      type="button"
      className={resolveButtonClass(item.tone, isPrimary)}
      onClick={() => onStatusAction(action)}
    >
      {item.actionLabel}
    </button>
  );
}

function StatusActionButtons(props: {
  readonly item: StatusPillModel;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const { item, onStatusAction, onDismissWake, onRetryWake, onCopyFallback } =
    props;
  const dismissKey = onDismissWake ? item.dismissKey : undefined;
  return (
    <>
      {item.retryTarget && (
        <RetryButton
          target={item.retryTarget}
          tone={item.tone}
          onRetryWake={onRetryWake}
        />
      )}
      {item.copyText && (
        <CopyButton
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

function ShelfRow(props: {
  readonly item: StatusPillModel;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const { item } = props;
  return (
    <div className="tec-row is-shelf" data-tone={item.tone}>
      <div className="tec-left">
        <span
          className={item.busy ? "tec-dot is-busy" : "tec-dot"}
          data-tone={item.tone}
          aria-hidden="true"
        />
        <span className="tec-title">{item.text}</span>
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

function SecondaryReplyShelf(props: {
  readonly label: string;
  readonly action: StatusPillAction;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
}): ReactElement {
  return (
    <div className="tec-row is-shelf" data-tone="warn">
      <div className="tec-left">
        <span className="tec-dot" data-tone="warn" aria-hidden="true" />
        <span className="tec-title">Agent replied</span>
      </div>
      <div className="tec-actions">
        <button
          type="button"
          className="tec-btn"
          onClick={() => props.onStatusAction(props.action)}
        >
          {props.label}
        </button>
      </div>
    </div>
  );
}

function CopyFallbackPanel(props: {
  readonly text: string;
  readonly onClose: () => void;
}): ReactElement {
  return (
    <section className="tec-drawer" aria-label="Copy fallback">
      <p className="tec-drawer-empty">
        Clipboard access is unavailable on this origin. Select and copy:
      </p>
      <textarea
        readOnly
        rows={3}
        value={props.text}
        onFocus={(ev) => ev.currentTarget.select()}
        style={{
          width: "100%",
          font: "400 12px/1.4 var(--mono)",
          color: "var(--fg)",
          background: "var(--wash)",
          border: "1px solid var(--line-2)",
          borderRadius: "7px",
          padding: "6px 8px",
        }}
      />
      <div className="tec-drawer-ft">
        <button type="button" className="tec-btn" onClick={props.onClose}>
          Close
        </button>
      </div>
    </section>
  );
}

function canRetractStatus(status: StatusPillModel): boolean {
  if (status.action?.kind === "cancel_pick") return false;
  if (status.action?.kind === "cancel_capture") return false;
  if (status.action?.kind === "undo_delete") return false;
  return true;
}

function formatTuckLabel(status: StatusPillModel): string {
  if (status.calmLabel) {
    return status.elapsedText
      ? `${status.calmLabel} · ${status.elapsedText}`
      : status.calmLabel;
  }
  return status.shortText ?? status.text;
}

function PrimaryLabel(props: {
  readonly status: StatusPillModel;
}): ReactElement {
  const { status } = props;
  if (status.calmLabel && status.elapsedText) {
    return (
      <>
        <span className="tec-title">{status.calmLabel}</span>
        <span className="tec-time">{status.elapsedText}</span>
      </>
    );
  }
  return <span className="tec-title">{status.text}</span>;
}

function renderConsoleHairline(status: StatusPillModel): ReactElement | null {
  if (status.drainDurationMs) {
    return (
      <div className="tec-rail" aria-hidden="true">
        <div
          key={`${status.tone}:${status.text}:${status.drainDurationMs}`}
          className="tec-fill is-draining"
          data-tone={status.tone}
          style={{ animationDuration: `${status.drainDurationMs}ms` }}
        />
      </div>
    );
  }
  if (status.busy || status.tone === "danger") {
    return (
      <div className="tec-rail" aria-hidden="true">
        <div
          className={status.busy ? "tec-fill is-busy" : "tec-fill"}
          data-tone={status.tone}
        />
      </div>
    );
  }
  return null;
}

function PrimaryRow(props: {
  readonly status: StatusPillModel;
  readonly hasDrawer: boolean;
  readonly drawerOpen: boolean;
  readonly retractable: boolean;
  readonly onToggleDrawer: () => void;
  readonly onTuck: () => void;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const { status, hasDrawer, drawerOpen, retractable } = props;
  const wrapRow = status.tone === "danger" && Boolean(status.copyText);
  return (
    <div
      className={wrapRow ? "tec-row is-wrap" : "tec-row"}
      data-tone={status.tone}
    >
      {hasDrawer ? (
        <button
          type="button"
          className="tec-left tec-left-trigger"
          aria-expanded={drawerOpen}
          onClick={props.onToggleDrawer}
        >
          <StatusPips status={status} />
          <PrimaryLabel status={status} />
        </button>
      ) : (
        <div className="tec-left">
          <StatusPips status={status} />
          <PrimaryLabel status={status} />
        </div>
      )}

      <div className="tec-actions">
        <StatusActionButtons
          item={status}
          onStatusAction={props.onStatusAction}
          onDismissWake={props.onDismissWake}
          onRetryWake={props.onRetryWake}
          onCopyFallback={props.onCopyFallback}
        />
        {hasDrawer && (
          <button
            type="button"
            className="tec-ic-btn"
            aria-label="Toggle run list"
            aria-expanded={drawerOpen}
            onClick={props.onToggleDrawer}
          >
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        )}
        {retractable && (
          <button
            type="button"
            className="tec-ic-btn"
            aria-label="Retract status console"
            onClick={props.onTuck}
          >
            <ArrowUpToLine size={14} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

function hasStatusDrawer(status: StatusPillModel): boolean {
  if (!status.drawerEnabled) return false;
  return (status.runs?.length ?? 0) > 0 || status.drawerOfflineHandoff === true;
}

function computeConsoleRestingHeight(el: HTMLElement): number {
  let drawerHeight = 0;
  for (const drawer of el.querySelectorAll<HTMLElement>(".tec-drawer")) {
    drawerHeight += drawer.offsetHeight;
  }
  return Math.max(0, Math.round(el.offsetHeight - drawerHeight));
}

function useTopEdgeInset(node: HTMLOutputElement | null): void {
  useEffect(() => {
    const root = document.documentElement;
    if (!node) {
      root.style.removeProperty("--pair-top-inset");
      return (): void => {
        root.style.removeProperty("--pair-top-inset");
      };
    }
    const sync = (): void => {
      const resting = computeConsoleRestingHeight(node);
      if (resting > 0) {
        root.style.setProperty("--pair-top-inset", `${resting}px`);
      } else {
        root.style.removeProperty("--pair-top-inset");
      }
    };
    sync();
    const ro =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    ro?.observe(node);
    return (): void => {
      ro?.disconnect();
      root.style.removeProperty("--pair-top-inset");
    };
  }, [node]);
}

function ConsoleTuckedBar(props: {
  readonly status: StatusPillModel;
  readonly onNode: (el: HTMLOutputElement | null) => void;
  readonly onExpand: () => void;
}): ReactElement {
  return (
    <div className="tec-stage" data-pair-ignore="1">
      <output ref={props.onNode} className="tec is-tucked" aria-live="polite">
        <button
          type="button"
          className="tec-tuck-btn"
          aria-label="Expand status console"
          onClick={props.onExpand}
        >
          <StatusPips status={props.status} />
          <span>{formatTuckLabel(props.status)}</span>
        </button>
        {renderConsoleHairline(props.status)}
      </output>
    </div>
  );
}

function ConsoleShelves(props: {
  readonly status: StatusPillModel;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const { status } = props;
  const extraStates = status.extraStates ?? [];
  return (
    <>
      {status.secondaryLabel && status.secondaryAction && (
        <SecondaryReplyShelf
          label={status.secondaryLabel}
          action={status.secondaryAction}
          onStatusAction={props.onStatusAction}
        />
      )}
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

function ConsoleExpanded(props: {
  readonly status: StatusPillModel;
  readonly drawerOpen: boolean;
  readonly copyFallbackText: string | null;
  readonly onNode: (el: HTMLOutputElement | null) => void;
  readonly onToggleDrawer: () => void;
  readonly onTuck: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onCopyFallback: (text: string | null) => void;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
}): ReactElement {
  const { status, drawerOpen, copyFallbackText } = props;
  const hasDrawer = hasStatusDrawer(status);
  const retractable = canRetractStatus(status);
  return (
    <div className="tec-stage" data-pair-ignore="1">
      <output
        ref={props.onNode}
        className="tec"
        aria-live="polite"
        data-tone={status.tone}
        data-busy={status.busy ? "true" : undefined}
      >
        <PrimaryRow
          status={status}
          hasDrawer={hasDrawer}
          drawerOpen={drawerOpen && hasDrawer}
          retractable={retractable}
          onToggleDrawer={props.onToggleDrawer}
          onTuck={props.onTuck}
          onStatusAction={props.onStatusAction}
          onDismissWake={props.onDismissWake}
          onRetryWake={props.onRetryWake}
          onCopyFallback={(text) => props.onCopyFallback(text)}
        />
        <ConsoleShelves
          status={status}
          onStatusAction={props.onStatusAction}
          onDismissWake={props.onDismissWake}
          onRetryWake={props.onRetryWake}
          onCopyFallback={(text) => props.onCopyFallback(text)}
        />
        {drawerOpen && hasDrawer && (
          <RunDrawer
            status={status}
            onOpenRun={props.onOpenRun}
            onCopyFallback={(text) => props.onCopyFallback(text)}
          />
        )}
        {copyFallbackText && (
          <CopyFallbackPanel
            text={copyFallbackText}
            onClose={() => props.onCopyFallback(null)}
          />
        )}
        {renderConsoleHairline(status)}
      </output>
    </div>
  );
}

export function TopEdgeConsole(
  props: TopEdgeConsoleProps,
): ReactElement | null {
  const { status, hidden, onStatusAction, onDismissWake, onRetryWake } = props;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [tucked, setTucked] = useState(false);
  const [copyFallbackText, setCopyFallbackText] = useState<string | null>(null);
  const [consoleNode, setConsoleNode] = useState<HTMLOutputElement | null>(
    null,
  );
  useTopEdgeInset(status && !hidden ? consoleNode : null);

  const handleOpenRun = useCallback(
    (run: CalmRunSummary): void => {
      const threadId = run.threadId ?? extractThreadIdFromRunId(run.runId);
      if (threadId) {
        setDrawerOpen(false);
        onStatusAction({ kind: "open_thread", threadId });
        return;
      }
      if (run.href) {
        setDrawerOpen(false);
        onStatusAction({ kind: "navigate_href", href: run.href });
      }
    },
    [onStatusAction],
  );

  if (!status || hidden) return null;

  if (tucked && canRetractStatus(status)) {
    return (
      <ConsoleTuckedBar
        status={status}
        onNode={setConsoleNode}
        onExpand={() => setTucked(false)}
      />
    );
  }

  return (
    <ConsoleExpanded
      status={status}
      drawerOpen={drawerOpen}
      copyFallbackText={copyFallbackText}
      onNode={setConsoleNode}
      onToggleDrawer={() => setDrawerOpen((prev) => !prev)}
      onTuck={() => {
        setDrawerOpen(false);
        setTucked(true);
      }}
      onOpenRun={handleOpenRun}
      onCopyFallback={setCopyFallbackText}
      onStatusAction={onStatusAction}
      onDismissWake={onDismissWake}
      onRetryWake={onRetryWake}
    />
  );
}
