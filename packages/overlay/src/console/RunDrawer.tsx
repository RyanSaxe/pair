/**
 * Expandable run list with step timelines, quiet pings, and offline handoff.
 */
import { type ReactElement, useRef } from "react";
import { AlertCircle, ArrowUpRight, Check, ChevronDown } from "lucide-react";
import type { LiveRunStep } from "@ryansaxe/pair-protocol/overlay-types";
import { CopyActionButton } from "../components/OverlayControls.tsx";
import { useTrackedSlots } from "../hooks/useConsoleLifecycle.ts";
import { useScrollIntoViewOnTruth } from "../hooks/useSurfaceLifecycle.ts";
import { useLiveClock } from "../state/liveClock.ts";
import {
  PING_CONFIRM_MS,
  PING_ERROR_MS,
  useRunAction,
  type RunActionController,
  type RunActionPhase,
} from "../state/runStatus.ts";
import { formatQuietDuration, formatUpdatedAgo } from "../state/storeUtils.ts";
import {
  isRunCurrentlyOpen,
  isRunJumpable,
  resolveRunFreshness,
  type RunFreshness,
} from "./consoleMachine.ts";
import { FoldShelf, resolveChipClass } from "./ConsoleShelves.tsx";
import type { CalmRunSummary, StatusPillModel } from "./statusTypes.ts";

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

function describePing(ping: RunActionController, label: string) {
  if (ping.done) {
    return { ariaLabel: `Pinged ${label}`, title: "Pinged agent" };
  }
  if (!ping.failed) {
    return { ariaLabel: `Quietly ping ${label}`, title: "Quietly ping agent" };
  }
  const detail = ping.errorMessage ? `: ${ping.errorMessage}` : "";
  return {
    ariaLabel: `Could not ping ${label}${detail}`,
    title: ping.errorMessage ?? "Could not ping agent",
  };
}

const PING_BUTTON_LABELS: Readonly<Record<RunActionPhase, string>> = {
  idle: "Ping agent",
  sending: "Pinging…",
  done: "Pinged",
  error: "Retry ping",
};

function RunPingBar(props: {
  readonly run: CalmRunSummary;
  readonly quietLabel: string;
  readonly ping: RunActionController;
}): ReactElement {
  const { run, quietLabel, ping } = props;
  const pinged = ping.done;
  const failed = ping.failed;
  const copy = describePing(ping, run.label);
  const note = failed && ping.errorMessage ? ping.errorMessage : quietLabel;
  return (
    <div className="tec-ping-bar ov-split ov-gap-8">
      <span
        className={
          failed
            ? "tec-ping-note ov-truncate is-error"
            : "tec-ping-note ov-truncate ov-fg-3"
        }
        role={failed ? "alert" : undefined}
      >
        {note}
      </span>
      <button
        type="button"
        className="tec-ping-btn ov-center ov-fixed ov-nowrap ov-gap-4"
        data-ping-run={run.runId}
        data-pinged={pinged ? "true" : undefined}
        data-ping-error={failed ? "true" : undefined}
        disabled={ping.busy}
        aria-label={copy.ariaLabel}
        title={copy.title}
        onClick={ping.trigger}
      >
        {pinged && <Check size={12} aria-hidden="true" />}
        {failed && <AlertCircle size={12} aria-hidden="true" />}
        <span>{PING_BUTTON_LABELS[ping.phase]}</span>
      </button>
    </div>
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

function RunRowNavSlot(props: {
  readonly jumpable: boolean;
  readonly currentlyOpen: boolean;
}): ReactElement | null {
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
  return null;
}

function resolveRunDotTone(
  state: CalmRunSummary["state"],
  freshness: RunFreshness,
): "danger" | "warn" | "accent" {
  if (state === "error") return "danger";
  return freshness === "stale" ? "warn" : "accent";
}

function RunStateGlyph(props: {
  readonly state: CalmRunSummary["state"];
  readonly freshness: RunFreshness;
}): ReactElement {
  if (props.state === "done") {
    return (
      <span className="tec-run-check ov-glyph" aria-hidden="true">
        <Check size={13} strokeWidth={2.5} />
      </span>
    );
  }
  return (
    <span
      className="tec-dot ov-fixed"
      data-tone={resolveRunDotTone(props.state, props.freshness)}
      aria-hidden="true"
    />
  );
}

function RunRowSubtitle(props: {
  readonly run: CalmRunSummary;
  readonly updatedLabel: string;
  readonly showDetail: boolean;
  readonly freshness: RunFreshness;
}): ReactElement | null {
  const { run, updatedLabel, showDetail, freshness } = props;
  const showStep = Boolean(run.currentStep && !showDetail);
  if (updatedLabel) {
    return (
      <span className="tec-run-sub ov-min0 ov-fg-2">
        {showDetail && (
          <>
            <span className="tec-run-elapsed ov-num ov-fixed ov-nowrap ov-fg-3">
              Running {run.elapsed.text}
            </span>
            <span
              className="tec-run-sub-sep ov-fixed ov-fg-3"
              aria-hidden="true"
            >
              ·
            </span>
          </>
        )}
        <span
          className="tec-run-fresh ov-num ov-fixed ov-nowrap ov-fg-3"
          data-freshness={freshness}
        >
          {updatedLabel}
        </span>
        {showStep && (
          <>
            <span
              className="tec-run-sub-sep ov-fixed ov-fg-3"
              aria-hidden="true"
            >
              ·
            </span>
            <span className="ov-truncate ov-min0">{run.currentStep}</span>
          </>
        )}
      </span>
    );
  }
  return (
    <span className="tec-run-sub ov-min0 ov-fg-2">
      <span className="tec-run-elapsed ov-num ov-fixed ov-nowrap ov-fg-3">
        {run.elapsed.text}
      </span>
      {showStep && (
        <>
          <span className="tec-run-sub-sep ov-fixed ov-fg-3" aria-hidden="true">
            ·
          </span>
          <span className="ov-truncate ov-min0">{run.currentStep}</span>
        </>
      )}
    </span>
  );
}

function RunRowBody(props: {
  readonly run: CalmRunSummary;
  readonly view: RunRowView;
  readonly freshness: RunFreshness;
  readonly updatedLabel: string;
  readonly showDetail: boolean;
}): ReactElement {
  const { run } = props;
  return (
    <>
      <span className="tec-run-glyph ov-glyph" aria-hidden="true">
        <RunStateGlyph state={run.state} freshness={props.freshness} />
      </span>
      <span className="tec-run-copy ov-min0">
        <span className="tec-run-head ov-min0">
          <span className="tec-run-title ov-truncate ov-min0 ov-fg">
            {run.label}
          </span>
        </span>
        <RunRowSubtitle
          run={run}
          updatedLabel={props.updatedLabel}
          showDetail={props.showDetail}
          freshness={props.freshness}
        />
      </span>
      <RunRowNavSlot
        jumpable={props.view.jumpable}
        currentlyOpen={props.view.currentlyOpen}
      />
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
      className="tec-row-toggle ov-glyph ov-fg-3"
      aria-label={`Toggle ${props.label} steps`}
      aria-expanded={props.open}
      onClick={props.onToggle}
    >
      <ChevronDown size={14} aria-hidden="true" />
    </button>
  );
}

function RunDetailFold(props: {
  readonly run: CalmRunSummary;
  readonly open: boolean;
  readonly hasTimeline: boolean;
  readonly canPing: boolean;
  readonly quietLabel: string;
  readonly ping: RunActionController;
}): ReactElement {
  return (
    <div
      className="tec-timeline-fold"
      data-open={props.open ? "true" : "false"}
      aria-hidden={!props.open}
    >
      <div className="tec-timeline-fold-inner">
        {props.hasTimeline && <RunTimeline run={props.run} />}
        {props.canPing && (
          <RunPingBar
            run={props.run}
            quietLabel={props.quietLabel}
            ping={props.ping}
          />
        )}
      </div>
    </div>
  );
}

function RunRowToggleSlot(props: {
  readonly canExpand: boolean;
  readonly canToggle: boolean;
  readonly label: string;
  readonly open: boolean;
  readonly onToggle: () => void;
}): ReactElement | null {
  if (props.canExpand) {
    return (
      <RunTimelineToggle
        label={props.label}
        open={props.open}
        onToggle={props.onToggle}
      />
    );
  }
  if (!props.canToggle) return null;
  return <span className="tec-row-toggle-spacer ov-fixed" aria-hidden="true" />;
}

function deriveRunRowState(opts: {
  readonly run: CalmRunSummary;
  readonly expanded: boolean;
  readonly canToggle: boolean;
  readonly openThreadId?: string | null;
  readonly staleRunMinutes: number;
  readonly nowMs: number;
  readonly staleAllowed: boolean;
  readonly hasPingHandler: boolean;
}) {
  const { run, expanded, openThreadId } = opts;
  const jumpable = isRunJumpable(run, openThreadId);
  const freshness = resolveRunFreshness(
    run,
    opts.staleAllowed ? opts.staleRunMinutes : 0,
    opts.nowMs,
  );
  const canPing =
    opts.staleAllowed && freshness === "stale" && opts.hasPingHandler;
  const hasTimeline = run.recentSteps.length > 0;
  const hasDetail = hasTimeline || canPing;
  const canExpand = hasDetail && opts.canToggle;
  return {
    jumpable,
    freshness,
    canPing,
    hasTimeline,
    hasDetail,
    canExpand,
    showDetail: hasDetail && expanded,
    view: {
      jumpable,
      currentlyOpen: isRunCurrentlyOpen(run, openThreadId),
      canToggle: canExpand,
    },
    updatedLabel:
      run.state === "running"
        ? formatUpdatedAgo(run.updatedAt, opts.nowMs)
        : "",
    quietLabel: canPing ? formatQuietDuration(run.updatedAt, opts.nowMs) : "",
  };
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
  const { run, onPingRun } = props;
  const clock = useLiveClock();
  const derived = deriveRunRowState({
    ...props,
    staleAllowed: clock.staleAllowed,
    hasPingHandler: Boolean(onPingRun),
  });
  const ping = useRunAction({
    kind: "ping",
    run: onPingRun ? () => onPingRun(run.runId) : undefined,
    resetAfterDoneMs: PING_CONFIRM_MS,
    resetAfterErrorMs: PING_ERROR_MS,
  });
  return (
    <div
      className={`tec-run-group ov-min0${derived.showDetail ? " is-expanded" : ""}`}
    >
      <div className="tec-run-row-shell ov-row ov-min0">
        <RunRowShell
          run={run}
          view={derived.view}
          expanded={derived.showDetail}
          onActivate={() =>
            derived.jumpable ? props.onOpenRun(run) : props.onToggle()
          }
        >
          <RunRowBody
            run={run}
            view={derived.view}
            freshness={derived.freshness}
            updatedLabel={derived.updatedLabel}
            showDetail={derived.showDetail}
          />
        </RunRowShell>
        <RunRowToggleSlot
          canExpand={derived.canExpand}
          canToggle={props.canToggle}
          label={run.label}
          open={derived.showDetail}
          onToggle={props.onToggle}
        />
      </div>
      {derived.hasDetail && (
        <RunDetailFold
          run={run}
          open={derived.showDetail}
          hasTimeline={derived.hasTimeline}
          canPing={derived.canPing}
          quietLabel={derived.quietLabel}
          ping={ping}
        />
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

function EarlierRunsSection(props: {
  readonly earlier: readonly CalmRunSummary[];
  readonly showEarlier: boolean;
  readonly activeRunId: string | null;
  readonly openThreadId?: string | null;
  readonly staleRunMinutes: number;
  readonly nowMs: number;
  readonly onToggleEarlier: () => void;
  readonly onToggleRun: (runId: string, activeRunId: string | null) => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onPingRun?: (runId: string) => Promise<void> | void;
}): ReactElement {
  const earlierListRef = useRef<HTMLDivElement | null>(null);
  useScrollIntoViewOnTruth(earlierListRef, props.showEarlier ? "open" : null);
  return (
    <div className="tec-earlier ov-min0">
      <button
        type="button"
        className="tec-earlier-btn ov-split ov-num ov-fg-3"
        aria-expanded={props.showEarlier}
        onClick={props.onToggleEarlier}
      >
        <span>Earlier · {props.earlier.length}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      <FoldShelf
        value={props.showEarlier ? props.earlier : null}
        render={(rows) => (
          <div ref={earlierListRef} className="tec-earlier-list ov-min0">
            <TrackedRunList
              runs={rows}
              soloEligible={false}
              activeRunId={props.activeRunId}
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
        <EarlierRunsSection
          earlier={earlier}
          showEarlier={props.showEarlier}
          activeRunId={activeRunId}
          openThreadId={props.openThreadId}
          staleRunMinutes={props.staleRunMinutes}
          nowMs={props.nowMs}
          onToggleEarlier={props.onToggleEarlier}
          onToggleRun={props.onToggleRun}
          onOpenRun={props.onOpenRun}
          onPingRun={props.onPingRun}
        />
      )}
    </section>
  );
}
