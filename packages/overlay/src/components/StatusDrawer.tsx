/**
 * Option C per-agent status drawer anchored to the floating status pill:
 * - Multiple agents: one crisp single-line row per agent (state dot/check,
 *   semibold label, inline truncated current step, monospace elapsed time,
 *   rotating chevron); clicking a row opens its connected vertical timeline
 *   rail (last 5 steps with mono HH:MM timestamps), one row open at a time.
 * - Single agent (or status-only): opens directly to its connected vertical
 *   timeline with no redundant accordion row.
 * - Offline state: quiet message and a Copy handoff button footer.
 */
import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, ChevronDown, Copy } from "lucide-react";
import type { LiveRunStep } from "@ryansaxe/pair-protocol/overlay-types";
import { copyTextSafely } from "../clipboard.ts";
import {
  extractThreadIdFromRunId,
  type CalmRunSummary,
} from "../state/calmStatus.ts";

const COPY_CONFIRM_MS = 1500;

export interface StatusDrawerProps {
  runs: readonly CalmRunSummary[];
  offlineHandoff?: boolean;
  handoffText?: string;
  onCopyFallback?: (text: string) => void;
  onOpenRun?: (run: CalmRunSummary) => void;
}

function isRunNavigable(run: CalmRunSummary): boolean {
  return Boolean(
    run.threadId || extractThreadIdFromRunId(run.runId) || run.href,
  );
}

function resolveStepVisualState(
  step: LiveRunStep,
  isLast: boolean,
  runState: CalmRunSummary["state"],
): "running" | "done" | "error" {
  if (step.status) return step.status;
  if (runState === "done") return "done";
  if (runState === "error" && isLast) return "error";
  return isLast ? "running" : "done";
}

function formatStepClock(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function AgentStateMark(props: {
  state: CalmRunSummary["state"];
}): ReactElement {
  if (props.state === "done") {
    return (
      <span className="st-dr-mark st-dr-check" aria-hidden="true">
        <Check size={12} strokeWidth={2.6} />
      </span>
    );
  }
  const dotCls =
    props.state === "error"
      ? "st-drawer-dot is-error"
      : "st-drawer-dot is-running";
  return (
    <span className="st-dr-mark" aria-hidden="true">
      <span className={dotCls} />
    </span>
  );
}

function DrawerTimeline(props: {
  run: CalmRunSummary;
  direct?: boolean;
}): ReactElement {
  const { run, direct } = props;
  const steps: readonly LiveRunStep[] =
    run.recentSteps.length > 0
      ? run.recentSteps
      : [{ text: run.currentStep, at: run.updatedAt, status: run.state }];
  const cls = direct ? "st-tl is-direct" : "st-tl";
  return (
    <ol className={cls}>
      {steps.map((step, idx) => {
        const isLast = idx === steps.length - 1;
        const stepState = resolveStepVisualState(step, isLast, run.state);
        let roleState: string = "past";
        if (isLast) {
          roleState = stepState === "done" ? "end" : stepState;
        }
        return (
          <li
            key={`${run.runId}:${step.at}:${step.text}`}
            className="st-tl-item"
            data-state={roleState}
          >
            <time className="st-tl-time">{formatStepClock(step.at)}</time>
            <span className="st-tl-text">{step.text}</span>
          </li>
        );
      })}
    </ol>
  );
}

function DrawerAgentRow(props: {
  run: CalmRunSummary;
  expanded: boolean;
  onToggle: () => void;
  onOpenRun?: (run: CalmRunSummary) => void;
}): ReactElement {
  const { run, expanded, onOpenRun } = props;
  const clickable = Boolean(onOpenRun) && isRunNavigable(run);
  return (
    <section className="st-drawer-agent-group" data-state={run.state}>
      <button
        type="button"
        className="st-drawer-agent"
        data-state={run.state}
        data-clickable={clickable ? "true" : undefined}
        aria-expanded={clickable ? undefined : expanded}
        onClick={() => {
          if (clickable && onOpenRun) onOpenRun(run);
          else props.onToggle();
        }}
      >
        <AgentStateMark state={run.state} />
        <span className="st-drawer-agent-main">
          <span className="st-drawer-agent-label">{run.label}</span>
          {run.currentStep && (
            <span className="st-drawer-agent-step">{run.currentStep}</span>
          )}
        </span>
        <span className="st-drawer-agent-time">{run.elapsed.text}</span>
        <span
          className={clickable ? "st-dr-jump" : "st-dr-chev"}
          aria-hidden="true"
        >
          {clickable ? <ArrowUpRight size={14} /> : <ChevronDown size={14} />}
        </span>
      </button>
      {!clickable && expanded && <DrawerTimeline run={run} />}
    </section>
  );
}

function DrawerHandoffFooter(props: {
  handoffText?: string;
  onCopyFallback?: (text: string) => void;
}): ReactElement {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const text = props.handoffText ?? "";
  return (
    <div className="st-drawer-ft">
      <button
        type="button"
        className="btn primary st-drawer-handoff-btn"
        disabled={!text}
        data-copied={copied ? "true" : undefined}
        onClick={() => {
          if (!text) return;
          void copyTextSafely(text).then((ok) => {
            if (!ok) {
              setCopied(false);
              props.onCopyFallback?.(text);
              return;
            }
            setCopied(true);
            if (timerRef.current !== null) {
              window.clearTimeout(timerRef.current);
            }
            timerRef.current = window.setTimeout(() => {
              timerRef.current = null;
              setCopied(false);
            }, COPY_CONFIRM_MS);
          });
        }}
      >
        {copied ? (
          <Check size={12} aria-hidden="true" />
        ) : (
          <Copy size={12} aria-hidden="true" />
        )}
        <span>{copied ? "Copied" : "Copy for agent"}</span>
      </button>
    </div>
  );
}

function DrawerSoloRun(props: {
  run: CalmRunSummary;
  onOpenRun?: (run: CalmRunSummary) => void;
}): ReactElement {
  const { run, onOpenRun } = props;
  const clickable = Boolean(onOpenRun) && isRunNavigable(run);
  return (
    <div className="st-drawer-solo">
      {clickable && onOpenRun ? (
        <button
          type="button"
          className="st-drawer-solo-hd st-drawer-solo-btn"
          onClick={() => onOpenRun(run)}
        >
          <span className="st-drawer-agent-label">{run.label}</span>
          <span className="st-drawer-solo-end">
            <span className="st-drawer-agent-time">{run.elapsed.text}</span>
            <ArrowUpRight size={13} className="st-dr-jump" aria-hidden="true" />
          </span>
        </button>
      ) : (
        <header className="st-drawer-solo-hd">
          <span className="st-drawer-agent-label">{run.label}</span>
          <span className="st-drawer-agent-time">{run.elapsed.text}</span>
        </header>
      )}
      <DrawerTimeline run={run} direct />
    </div>
  );
}

function DrawerEarlierSection(props: {
  runs: readonly CalmRunSummary[];
  expandedRunId: string | null;
  onToggleRun: (runId: string) => void;
  onOpenRun?: (run: CalmRunSummary) => void;
}): ReactElement | null {
  const [open, setOpen] = useState(false);
  if (props.runs.length === 0) return null;
  return (
    <div className="st-drawer-earlier" data-open={open ? "true" : undefined}>
      <button
        type="button"
        className="st-drawer-earlier-btn"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>Earlier ({props.runs.length})</span>
        <ChevronDown size={13} className="st-dr-chev" aria-hidden="true" />
      </button>
      {open && (
        <div className="st-drawer-list">
          {props.runs.map((run) => (
            <DrawerAgentRow
              key={run.runId}
              run={run}
              expanded={props.expandedRunId === run.runId}
              onToggle={() => props.onToggleRun(run.runId)}
              onOpenRun={props.onOpenRun}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function partitionDrawerRuns(runs: readonly CalmRunSummary[]): {
  current: readonly CalmRunSummary[];
  earlier: readonly CalmRunSummary[];
} {
  const current = runs.filter((run) => !run.stale);
  const earlier = runs.filter((run) => run.stale === true);
  if (current.length === 0 && earlier.length > 0) {
    return { current: earlier, earlier: [] };
  }
  return { current, earlier };
}

function DrawerBody(props: {
  runs: readonly CalmRunSummary[];
  offlineHandoff?: boolean;
  expandedRunId: string | null;
  onToggleRun: (runId: string) => void;
  onOpenRun?: (run: CalmRunSummary) => void;
}): ReactElement {
  const { current, earlier } = partitionDrawerRuns(props.runs);
  if (current.length > 1) {
    return (
      <>
        <div className="st-drawer-list">
          {current.map((run) => (
            <DrawerAgentRow
              key={run.runId}
              run={run}
              expanded={props.expandedRunId === run.runId}
              onToggle={() => props.onToggleRun(run.runId)}
              onOpenRun={props.onOpenRun}
            />
          ))}
        </div>
        <DrawerEarlierSection
          runs={earlier}
          expandedRunId={props.expandedRunId}
          onToggleRun={props.onToggleRun}
          onOpenRun={props.onOpenRun}
        />
      </>
    );
  }
  const single = current[0];
  if (single) {
    return (
      <>
        <DrawerSoloRun run={single} onOpenRun={props.onOpenRun} />
        <DrawerEarlierSection
          runs={earlier}
          expandedRunId={props.expandedRunId}
          onToggleRun={props.onToggleRun}
          onOpenRun={props.onOpenRun}
        />
      </>
    );
  }
  return (
    <div className="st-drawer-empty">
      {props.offlineHandoff
        ? "No live agent is connected. Notes stay saved locally as drafts."
        : "No recent agent steps."}
    </div>
  );
}

export function StatusDrawer(props: StatusDrawerProps): ReactElement {
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const toggleRun = (runId: string): void => {
    setExpandedRunId((prev) => (prev === runId ? null : runId));
  };

  return (
    <dialog open className="status-drawer" aria-label="Agent activity">
      <div className="st-drawer-scroll">
        <DrawerBody
          runs={props.runs}
          offlineHandoff={props.offlineHandoff}
          expandedRunId={expandedRunId}
          onToggleRun={toggleRun}
          onOpenRun={props.onOpenRun}
        />
      </div>
      {props.offlineHandoff && (
        <DrawerHandoffFooter
          handoffText={props.handoffText}
          onCopyFallback={props.onCopyFallback}
        />
      )}
    </dialog>
  );
}
