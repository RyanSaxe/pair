/**
 * Expandable run list with step timelines, quiet pings, and offline handoff.
 */
import type { ReactElement } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  BellRing,
  Check,
  ChevronDown,
} from "lucide-react";
import type { LiveRunStep } from "@ryansaxe/pair-protocol/overlay-types";
import { CopyActionButton } from "../components/OverlayControls.tsx";
import { usePingRun, useTrackedSlots } from "../hooks/useConsoleLifecycle.ts";
import { formatUpdatedAgo } from "../state/storeUtils.ts";
import {
  isRunCurrentlyOpen,
  isRunJumpable,
  resolveRunFreshness,
  type RunFreshness,
} from "./consoleMachine.ts";
import { FoldShelf, resolveChipClass } from "./ConsoleShelves.tsx";
import type { CalmRunSummary, StatusPillModel } from "./statusTypes.ts";

type PingRun = ReturnType<typeof usePingRun>;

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

function describePing(ping: PingRun, label: string) {
  if (ping.phase === "pinged") {
    return { ariaLabel: `Pinged ${label}`, title: "Pinged agent" };
  }
  if (ping.phase !== "error") {
    return { ariaLabel: `Quietly ping ${label}`, title: "Quietly ping agent" };
  }
  const detail = ping.errorMessage ? `: ${ping.errorMessage}` : "";
  return {
    ariaLabel: `Could not ping ${label}${detail}`,
    title: ping.errorMessage ?? "Could not ping agent",
  };
}

const PING_ICONS: Readonly<Record<PingRun["phase"], ReactElement>> = {
  idle: <BellRing size={13} aria-hidden="true" />,
  sending: <BellRing size={13} aria-hidden="true" />,
  pinged: <Check size={12} aria-hidden="true" />,
  error: <AlertCircle size={12} aria-hidden="true" />,
};

function PingRunButton(props: {
  readonly run: CalmRunSummary;
  readonly ping: PingRun;
}): ReactElement {
  const { run, ping } = props;
  const pinged = ping.phase === "pinged";
  const failed = ping.phase === "error";
  const copy = describePing(ping, run.label);
  return (
    <button
      type="button"
      className="tec-ping-btn ov-center ov-fixed ov-gap-4"
      data-ping-run={run.runId}
      data-pinged={pinged ? "true" : undefined}
      data-ping-error={failed ? "true" : undefined}
      disabled={ping.phase === "sending"}
      aria-label={copy.ariaLabel}
      title={copy.title}
      onClick={ping.trigger}
    >
      {PING_ICONS[ping.phase]}
      {(pinged || failed) && <span>{pinged ? "Pinged" : "Failed"}</span>}
    </button>
  );
}

const stepSlotKey = (step: LiveRunStep): string => `${step.at}:${step.text}`;
const runSlotKey = (run: CalmRunSummary): string => run.runId;

function RunTimeline(props: { readonly run: CalmRunSummary }): ReactElement {
  const { run } = props;
  const { slots, activeByKey, prune } = useTrackedSlots(
    run.recentSteps,
    stepSlotKey,
  );
  const lastStep = run.recentSteps.at(-1);
  const lastKey = lastStep ? stepSlotKey(lastStep) : null;
  return (
    <ol className="tec-tl ov-col ov-min0" aria-label={`${run.label} steps`}>
      {slots.map((slot) => (
        <li key={slot.key} className="tec-tl-slot ov-min0">
          <FoldShelf
            value={activeByKey.get(slot.key) ?? null}
            animateOnMount={slot.animateOnMount}
            onExited={() => prune(slot.key)}
            render={(step) => {
              const state = resolveStepState(
                step,
                slot.key === lastKey,
                run.state,
              );
              const clock = formatStepClock(step.at);
              return (
                <div
                  data-step-key={slot.key}
                  className="tec-tl-item ov-min0 ov-fg-2"
                  data-state={state}
                >
                  <span className="tec-tl-inner ov-min0">
                    {clock && (
                      <span className="tec-tl-time ov-num ov-fixed ov-fg-3">
                        {clock}
                      </span>
                    )}
                    <span className="tec-tl-text ov-min0">{step.text}</span>
                  </span>
                </div>
              );
            }}
          />
        </li>
      ))}
    </ol>
  );
}

interface RunRowView {
  readonly jumpable: boolean;
  readonly currentlyOpen: boolean;
  readonly canToggle: boolean;
}

function RunRowTrailing(props: RunRowView): ReactElement | null {
  if (props.jumpable) {
    return (
      <span className="tec-row-jump ov-glyph ov-fg-3" aria-hidden="true">
        <ArrowUpRight size={14} />
      </span>
    );
  }
  if (props.currentlyOpen) {
    return (
      <span className="tec-row-viewing ov-fixed ov-nowrap ov-fg-3">
        Viewing
      </span>
    );
  }
  return props.canToggle ? (
    <span className="tec-row-chev ov-glyph ov-fg-3" aria-hidden="true">
      <ChevronDown size={13} />
    </span>
  ) : null;
}

function RunStateGlyph(props: {
  readonly state: CalmRunSummary["state"];
}): ReactElement {
  return props.state === "done" ? (
    <span className="tec-run-check ov-glyph" aria-hidden="true">
      <Check size={13} strokeWidth={2.5} />
    </span>
  ) : (
    <span
      className="tec-dot ov-fixed"
      data-tone={props.state === "error" ? "danger" : "accent"}
      aria-hidden="true"
    />
  );
}

function RunRowSubtitle(props: {
  readonly updatedLabel: string;
  readonly currentStep?: string;
  readonly showStep: boolean;
  readonly freshness: RunFreshness;
}): ReactElement | null {
  const { updatedLabel, currentStep, showStep, freshness } = props;
  if (updatedLabel) {
    return (
      <span className="tec-run-sub ov-min0 ov-fg-2">
        <span
          className="tec-run-fresh ov-num ov-fixed ov-nowrap ov-fg-3"
          data-freshness={freshness}
        >
          {updatedLabel}
        </span>
        {showStep && (
          <span className="tec-run-sub-sep ov-fixed ov-fg-3" aria-hidden="true">
            ·
          </span>
        )}
        {showStep && <span className="ov-truncate ov-min0">{currentStep}</span>}
      </span>
    );
  }
  if (!currentStep) return null;
  return (
    <span
      className="tec-run-sub-fold"
      data-open={showStep ? "true" : "false"}
      aria-hidden={!showStep || undefined}
    >
      <span className="tec-run-sub-fold-inner">
        <span className="tec-run-sub ov-min0 ov-fg-2">
          <span className="ov-truncate ov-min0">{currentStep}</span>
        </span>
      </span>
    </span>
  );
}

function RunRowBody(props: {
  readonly run: CalmRunSummary;
  readonly view: RunRowView;
  readonly freshness: RunFreshness;
  readonly nowMs: number;
  readonly showTimeline: boolean;
}): ReactElement {
  const { run } = props;
  const updatedLabel =
    run.state === "running" ? formatUpdatedAgo(run.updatedAt, props.nowMs) : "";
  const showStep = Boolean(run.currentStep && !props.showTimeline);
  return (
    <>
      <span className="tec-run-glyph ov-glyph" aria-hidden="true">
        <RunStateGlyph state={run.state} />
      </span>
      <span className="tec-run-copy ov-min0">
        <span className="tec-run-head ov-min0">
          <span className="tec-run-title ov-truncate ov-min0 ov-fg">
            {run.label}
          </span>
          <span className="tec-run-time ov-num ov-fixed ov-nowrap ov-fg-3">
            {run.elapsed.text}
          </span>
        </span>
        <RunRowSubtitle
          updatedLabel={updatedLabel}
          currentStep={run.currentStep}
          showStep={showStep}
          freshness={props.freshness}
        />
      </span>
      <RunRowTrailing {...props.view} />
    </>
  );
}

function RunRowShell(props: {
  readonly run: CalmRunSummary;
  readonly view: RunRowView;
  readonly expanded: boolean;
  readonly onActivate: () => void;
  readonly children: ReactElement;
}): ReactElement {
  const { jumpable, canToggle } = props.view;
  const done = props.run.state === "done" ? " is-done" : "";
  if (!jumpable && !canToggle) {
    return (
      <div className={`tec-run-row ov-row ov-fill${done} is-static`}>
        {props.children}
      </div>
    );
  }
  return (
    <button
      type="button"
      className={`tec-run-row ov-row ov-fill${jumpable ? " is-nav" : ""}${done}`}
      aria-expanded={jumpable ? undefined : props.expanded}
      onClick={props.onActivate}
    >
      {props.children}
    </button>
  );
}

function RunTimelineToggle(props: {
  readonly label: string;
  readonly open: boolean;
  readonly onToggle: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="tec-ic-btn ov-glyph ov-fg-2"
      aria-label={`Toggle ${props.label} steps`}
      aria-expanded={props.open}
      onClick={props.onToggle}
    >
      <ChevronDown size={13} aria-hidden="true" />
    </button>
  );
}

function RunTimelineFold(props: {
  readonly run: CalmRunSummary;
  readonly open: boolean;
}): ReactElement {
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
  const { run, expanded, openThreadId } = props;
  const jumpable = isRunJumpable(run, openThreadId);
  const view = {
    jumpable,
    currentlyOpen: isRunCurrentlyOpen(run, openThreadId),
    canToggle: props.canToggle,
  };
  const hasTimeline = run.recentSteps.length > 0;
  const showTimeline = hasTimeline && expanded;
  const showTimelineToggle = jumpable && hasTimeline && props.canToggle;
  const freshness = resolveRunFreshness(
    run,
    props.staleRunMinutes,
    props.nowMs,
  );
  const ping = usePingRun(run.runId, props.onPingRun);
  return (
    <div className="tec-run-group ov-min0">
      <div className="tec-run-row-shell ov-row ov-min0 ov-gap-2">
        <RunRowShell
          run={run}
          view={view}
          expanded={expanded}
          onActivate={() =>
            jumpable ? props.onOpenRun(run) : props.onToggle()
          }
        >
          <RunRowBody
            run={run}
            view={view}
            freshness={freshness}
            nowMs={props.nowMs}
            showTimeline={showTimeline}
          />
        </RunRowShell>
        {showTimelineToggle && (
          <RunTimelineToggle
            label={run.label}
            open={showTimeline}
            onToggle={props.onToggle}
          />
        )}
        {freshness === "stale" && props.onPingRun && (
          <PingRunButton run={run} ping={ping} />
        )}
      </div>
      {ping.phase === "error" && ping.errorMessage && (
        <div className="inline-error ov-split ov-fg ov-gap-8" role="alert">
          <span>{ping.errorMessage}</span>
        </div>
      )}
      {hasTimeline && <RunTimelineFold run={run} open={showTimeline} />}
    </div>
  );
}

function OfflineDrawerBody(props: {
  readonly copyText?: string;
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  return (
    <div className="tec-offline-body">
      <p className="tec-drawer-empty ov-fg-2">
        Copy your notes to hand off to an agent.
      </p>
      {props.copyText && (
        <div className="tec-drawer-ft ov-gap-8">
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

function TrackedRunList(props: {
  readonly runs: readonly CalmRunSummary[];
  readonly soloEligible: boolean;
  readonly activeRunId: string | null;
  readonly openThreadId?: string | null;
  readonly staleRunMinutes: number;
  readonly nowMs: number;
  readonly onToggleRun: (runId: string, activeRunId: string | null) => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onPingRun?: (runId: string) => Promise<void> | void;
}): ReactElement {
  const { slots, activeByKey, prune } = useTrackedSlots(props.runs, runSlotKey);
  const solo = props.soloEligible && props.runs.length === 1;
  return (
    <>
      {slots.map((slot) => (
        <FoldShelf
          key={slot.key}
          value={activeByKey.get(slot.key) ?? null}
          animateOnMount={slot.animateOnMount}
          onExited={() => prune(slot.key)}
          render={(run) => (
            <RunRow
              run={run}
              expanded={solo || props.activeRunId === run.runId}
              canToggle={!solo}
              openThreadId={props.openThreadId}
              staleRunMinutes={props.staleRunMinutes}
              nowMs={props.nowMs}
              onToggle={() =>
                solo
                  ? undefined
                  : props.onToggleRun(run.runId, props.activeRunId)
              }
              onOpenRun={props.onOpenRun}
              onPingRun={props.onPingRun}
            />
          )}
        />
      ))}
    </>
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

  return (
    <section
      className="tec-drawer ov-fixed ov-min0 ov-gap-2"
      aria-label="Agent activity"
    >
      {props.status.drawerOfflineHandoff ? (
        <OfflineDrawerBody
          copyText={props.status.copyText}
          onCopyFallback={props.onCopyFallback}
        />
      ) : (
        <TrackedRunList
          runs={primary}
          soloEligible
          activeRunId={activeRunId}
          openThreadId={props.openThreadId}
          staleRunMinutes={props.staleRunMinutes}
          nowMs={props.nowMs}
          onToggleRun={props.onToggleRun}
          onOpenRun={props.onOpenRun}
          onPingRun={props.onPingRun}
        />
      )}
      {earlier.length > 0 && (
        <div className="tec-earlier ov-min0">
          <button
            type="button"
            className="tec-earlier-btn ov-split ov-num ov-fg-3"
            aria-expanded={props.showEarlier}
            onClick={props.onToggleEarlier}
          >
            <span>Earlier · {earlier.length}</span>
            <ChevronDown size={13} aria-hidden="true" />
          </button>
          <FoldShelf
            value={props.showEarlier ? earlier : null}
            render={(rows) => (
              <div className="tec-earlier-list ov-min0">
                <TrackedRunList
                  runs={rows}
                  soloEligible={false}
                  activeRunId={activeRunId}
                  openThreadId={props.openThreadId}
                  staleRunMinutes={props.staleRunMinutes}
                  nowMs={props.nowMs}
                  onToggleRun={props.onToggleRun}
                  onOpenRun={props.onOpenRun}
                  onPingRun={props.onPingRun}
                />
              </div>
            )}
          />
        </div>
      )}
    </section>
  );
}
