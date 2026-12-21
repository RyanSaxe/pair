/**
 * Subcomponents and pure helpers for the Unified Top-Edge Console.
 */
import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, ChevronDown, Copy, X } from "lucide-react";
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

function RunTimeline(props: { readonly run: CalmRunSummary }): ReactElement {
  const { run } = props;
  const steps = run.recentSteps;
  return (
    <ol className="tec-tl" aria-label={`${run.label} steps`}>
      {steps.map((step, idx) => {
        const state = resolveStepState(
          step,
          idx === steps.length - 1,
          run.state,
        );
        const clock = formatStepClock(step.at);
        return (
          <li
            key={`${step.at}:${step.text}`}
            className="tec-tl-item"
            data-state={state}
          >
            {clock && <span className="tec-tl-time">{clock}</span>}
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
      <span className="tec-row-pill">
        <span>Open</span>
        <ArrowUpRight size={12} aria-hidden="true" />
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

export function RunRow(props: {
  readonly run: CalmRunSummary;
  readonly expanded: boolean;
  readonly canToggle: boolean;
  readonly openThreadId?: string | null;
  readonly onToggle: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
}): ReactElement {
  const { run, expanded, canToggle, openThreadId, onOpenRun } = props;
  const jumpable = isRunJumpable(run, openThreadId);
  const currentlyOpen = isRunCurrentlyOpen(run, openThreadId);
  const interactive = jumpable || canToggle;
  const hasTimeline = !jumpable && run.recentSteps.length > 0;
  const showTimeline = hasTimeline && expanded;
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
      <span className="tec-run-copy">
        <span className="tec-run-head">
          <span className="tec-run-title">{run.label}</span>
          <span className="tec-run-time">{run.elapsed.text}</span>
        </span>
        {run.currentStep && !showTimeline && (
          <span className="tec-run-sub">{run.currentStep}</span>
        )}
      </span>
      <RunRowTrailing
        jumpable={jumpable}
        currentlyOpen={currentlyOpen}
        expandable={!jumpable && canToggle}
      />
    </>
  );

  return (
    <div className="tec-run-group">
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

export function SecondaryReplyShelf(props: {
  readonly label: string;
  readonly action: StatusPillAction;
  readonly onStatusAction: (action: StatusPillAction) => void;
}): ReactElement {
  return (
    <div className="tec-shelf" data-tone="accent">
      <div className="tec-left">
        <span className="tec-dot" data-tone="accent" aria-hidden="true" />
        <span className="tec-shelf-title">Agent replied</span>
      </div>
      <div className="tec-actions">
        <button
          type="button"
          className="tec-chip is-accent"
          onClick={() => props.onStatusAction(props.action)}
        >
          {props.label}
        </button>
      </div>
    </div>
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
