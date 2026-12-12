/**
 * Option C per-agent status drawer anchored to the floating status pill:
 * - Multiple agents: one quiet 44px row per agent (state dot, 600 13px label,
 *   ellipsis current step, tabular elapsed minutes); clicking a row expands
 *   its last 5 steps (28px rows, done check in --ok, current pulsing dot),
 *   with strictly one row expanded at a time.
 * - Single agent (or status-only): opens directly to its steps with no
 *   redundant row header.
 * - Offline state: quiet message and a Copy handoff button footer.
 */
import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import type { LiveRunStep } from "@pair/protocol/overlay-types";
import { copyTextSafely } from "../clipboard.ts";
import type { CalmRunSummary } from "../state/calmStatus.ts";

const COPY_CONFIRM_MS = 1500;

export interface StatusDrawerProps {
  runs: readonly CalmRunSummary[];
  offlineHandoff?: boolean;
  handoffText?: string;
  onCopyFallback?: (text: string) => void;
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

function StepStateIndicator(props: {
  state: "running" | "done" | "error";
}): ReactElement {
  if (props.state === "done") {
    return (
      <span className="st-step-ic is-done" aria-hidden="true">
        <Check size={12} />
      </span>
    );
  }
  const cls =
    props.state === "error" ? "st-step-dot is-error" : "st-step-dot is-running";
  return <span className={cls} aria-hidden="true" />;
}

function DrawerStepsList(props: {
  run: CalmRunSummary;
  direct?: boolean;
}): ReactElement {
  const { run, direct } = props;
  const steps: readonly LiveRunStep[] =
    run.recentSteps.length > 0
      ? run.recentSteps
      : [{ text: run.currentStep, at: run.updatedAt, status: run.state }];
  const cls = direct ? "st-drawer-steps is-direct" : "st-drawer-steps";
  return (
    <ul className={cls}>
      {steps.map((step, idx) => {
        const isLast = idx === steps.length - 1;
        const stepState = resolveStepVisualState(step, isLast, run.state);
        return (
          <li
            key={`${run.runId}:${step.at}:${step.text}`}
            className="st-drawer-step"
            data-state={stepState}
          >
            <StepStateIndicator state={stepState} />
            <span className="st-step-text">{step.text}</span>
          </li>
        );
      })}
    </ul>
  );
}

function DrawerAgentRow(props: {
  run: CalmRunSummary;
  expanded: boolean;
  onToggle: () => void;
}): ReactElement {
  const { run, expanded } = props;
  return (
    <div className="st-drawer-agent-group">
      <button
        type="button"
        className="st-drawer-agent"
        data-state={run.state}
        aria-expanded={expanded}
        onClick={props.onToggle}
      >
        <span className="st-drawer-dot" aria-hidden="true" />
        <span className="st-drawer-agent-main">
          <span className="st-drawer-agent-label">{run.label}</span>
          <span className="st-drawer-agent-step">{run.currentStep}</span>
        </span>
        <span className="st-drawer-agent-time">{run.elapsed.text}</span>
      </button>
      {expanded && <DrawerStepsList run={run} />}
    </div>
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
        <span>{copied ? "Copied" : "Copy handoff"}</span>
      </button>
    </div>
  );
}

function DrawerBody(props: {
  runs: readonly CalmRunSummary[];
  offlineHandoff?: boolean;
  expandedRunId: string | null;
  onToggleRun: (runId: string) => void;
}): ReactElement {
  if (props.runs.length > 1) {
    return (
      <div className="st-drawer-list">
        {props.runs.map((run) => (
          <DrawerAgentRow
            key={run.runId}
            run={run}
            expanded={props.expandedRunId === run.runId}
            onToggle={() => props.onToggleRun(run.runId)}
          />
        ))}
      </div>
    );
  }
  const single = props.runs[0];
  if (single) {
    return <DrawerStepsList run={single} direct />;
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
