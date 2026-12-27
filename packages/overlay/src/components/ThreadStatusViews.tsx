import { type ReactElement, useRef, useState } from "react";
import { ArrowDown, Check, ChevronDown, Sparkles } from "lucide-react";
import type {
  DeliveryReceipt,
  LiveRun,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  useHeightFold,
  useRevealAfterDelay,
} from "../hooks/useConsoleLifecycle.ts";
import {
  MOTION_FOLD_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import {
  formatStageElapsed,
  type ThreadDeliveryStage,
  useLiveElapsedSeconds,
} from "../store/optimisticFeedback.ts";
import { formatQuietDuration } from "../state/storeUtils.ts";
import {
  formatFullTimestamp,
  formatMessageTimestamp,
} from "../workbench/workbenchModel.ts";
import { type RetryWake, WakeDeliveryBanner } from "./OverlayControls.tsx";

/** Empirical pickup threshold: normal mid-turn waits are 40-55s; offer Ping at 60s. */
const SENT_PING_THRESHOLD_SEC = 60;
const SENT_DELAYED_REVEAL_MS = 450;

const STAGE_PING_LABELS: Readonly<Record<"idle" | "sending" | "sent", string>> =
  {
    idle: "Ping",
    sending: "Pinging…",
    sent: "Pinged",
  };

export function MessageAckBadge(props: {
  readonly label?: string;
}): ReactElement {
  return (
    <output className="msg-ack ov-inline ov-fg-3 ov-gap-4">
      <Check size={12} aria-hidden="true" />
      <span>{props.label ?? "Acknowledged"}</span>
    </output>
  );
}

function StageGlyph(props: {
  readonly phase: ThreadDeliveryStage["phase"];
}): ReactElement {
  if (props.phase === "sent") return <Check size={12} aria-hidden="true" />;
  if (props.phase === "working") {
    return (
      <Sparkles size={12} className="msg-stage-spark" aria-hidden="true" />
    );
  }
  return <span className="status-dot is-accent is-pulse" aria-hidden="true" />;
}

function StagePingButton(props: {
  readonly onPing: () => Promise<unknown>;
}): ReactElement {
  const [phase, setPhase] = useState<"idle" | "sending" | "sent">("idle");
  return (
    <button
      type="button"
      className="msg-stage-ping ov-fixed"
      disabled={phase !== "idle"}
      onClick={() => {
        if (phase !== "idle") return;
        setPhase("sending");
        void props.onPing().then(
          () => setPhase("sent"),
          () => setPhase("idle"),
        );
      }}
    >
      {STAGE_PING_LABELS[phase]}
    </button>
  );
}

function StageStepDot(props: {
  readonly status?: "running" | "done" | "error";
}): ReactElement {
  if (props.status === "running") {
    return (
      <span className="msg-step-node" data-status="running" aria-hidden="true">
        <span className="msg-step-live-dot" />
      </span>
    );
  }
  if (props.status === "error") {
    return (
      <span className="msg-step-node" data-status="error" aria-hidden="true">
        <span className="status-dot is-danger" />
      </span>
    );
  }
  return (
    <span className="msg-step-node" data-status="done" aria-hidden="true">
      <span className="msg-step-done-dot" />
    </span>
  );
}

export function StageStepsDrawer(props: {
  readonly open: boolean;
  readonly steps?: LiveRun["steps"];
}): ReactElement | null {
  const activeSteps = props.open && props.steps?.length ? props.steps : null;
  const { mounted, open, value } = useFoldPresence(
    activeSteps,
    MOTION_FOLD_EXIT_MS,
  );
  const foldRef = useRef<HTMLDivElement | null>(null);
  useHeightFold(foldRef, { mounted, open, ms: MOTION_FOLD_EXIT_MS });
  if (!mounted || !value) return null;
  return (
    <div
      ref={foldRef}
      className="msg-steps-fold"
      data-open={open ? "true" : "false"}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
    >
      <ol className="msg-steps" aria-label="Status updates">
        {value.map((step) => (
          <li
            key={`${step.at}:${step.text}`}
            className="msg-step"
            data-status={step.status ?? "done"}
          >
            <StageStepDot status={step.status} />
            <span className="msg-step-text">{step.text}</span>
            <time
              className="msg-step-time ov-fg-3 ov-num ov-fixed ov-nowrap"
              dateTime={step.at}
              title={formatFullTimestamp(step.at) || undefined}
            >
              {formatMessageTimestamp(step.at)}
            </time>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function ThreadHistoryLoader(props: {
  readonly loading: boolean;
}): ReactElement | null {
  if (!props.loading) return null;
  return (
    <output
      className="thread-history-loader ov-center ov-fg-3"
      aria-live="polite"
    >
      <span className="thread-history-spin" aria-hidden="true" />
      <span>Loading earlier messages…</span>
    </output>
  );
}

function StageChevron(props: { readonly expanded: boolean }): ReactElement {
  return (
    <ChevronDown
      size={11}
      className="msg-stage-chev ov-fixed"
      data-open={props.expanded ? "true" : undefined}
      aria-hidden="true"
    />
  );
}

function SentStageContent(props: {
  readonly delayed: boolean;
  readonly elapsedLabel: string | null;
  readonly hasSteps: boolean;
  readonly expanded: boolean;
}): ReactElement {
  const { delayed, elapsedLabel, hasSteps, expanded } = props;
  return (
    <span className="msg-stage-row">
      <span className="msg-stage-icon" aria-hidden="true">
        {delayed ? (
          <span className="status-dot is-warn" />
        ) : (
          <Check size={12} className="msg-stage-check" />
        )}
      </span>
      <span className="msg-stage-main">
        <span className="ov-fixed">Sent</span>
        <span aria-hidden="true">·</span>
        {!delayed && (
          <span className="status-dot is-accent is-pulse" aria-hidden="true" />
        )}
        <span className={delayed ? "msg-stage-text" : "msg-stage-text working"}>
          Waiting for agent
        </span>
        {hasSteps && <StageChevron expanded={expanded} />}
      </span>
      {elapsedLabel && (
        <span className="msg-stage-age ov-num ov-fixed">{elapsedLabel}</span>
      )}
    </span>
  );
}

function SentDeliveryStage(props: {
  readonly sinceMs: number | null;
  readonly elapsedSec: number;
  readonly elapsedLabel: string | null;
  readonly hasSteps: boolean;
  readonly expanded: boolean;
  readonly onToggle?: () => void;
  readonly onPingAgain?: () => Promise<unknown>;
}): ReactElement {
  const { sinceMs, elapsedSec, elapsedLabel, hasSteps, expanded, onToggle } =
    props;
  const settled = useRevealAfterDelay(sinceMs, SENT_DELAYED_REVEAL_MS);
  const delayed = settled && elapsedSec >= SENT_PING_THRESHOLD_SEC;
  const content = (
    <SentStageContent
      delayed={delayed}
      elapsedLabel={elapsedLabel}
      hasSteps={hasSteps}
      expanded={expanded}
    />
  );
  return (
    <output
      className="msg-ack msg-stage msg-stage-sent-shell ov-fg-3 ov-min0"
      data-phase="sent"
      data-delayed={delayed ? "true" : undefined}
    >
      {hasSteps && onToggle ? (
        <button
          type="button"
          className="msg-stage-toggle ov-fg-3 ov-min0"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          {content}
        </button>
      ) : (
        content
      )}
      {delayed && props.onPingAgain && (
        <StagePingButton onPing={props.onPingAgain} />
      )}
    </output>
  );
}

function ActiveStageLine(props: {
  readonly stage: ThreadDeliveryStage;
  readonly elapsedLabel: string | null;
  readonly hasSteps: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): ReactElement {
  const { stage, elapsedLabel, hasSteps, expanded, onToggle } = props;
  const body = (
    <span className="msg-stage-row">
      <span className="msg-stage-icon" aria-hidden="true">
        <StageGlyph phase={stage.phase} />
      </span>
      <span className="msg-stage-main">
        <span
          className={
            stage.phase === "working"
              ? "msg-stage-text working"
              : "msg-stage-text"
          }
        >
          {stage.label}
        </span>
        {hasSteps && <StageChevron expanded={expanded} />}
      </span>
      {elapsedLabel && (
        <span className="msg-stage-age ov-num ov-fixed">{elapsedLabel}</span>
      )}
    </span>
  );
  if (!hasSteps) {
    return (
      <output className="msg-stage ov-fg-3 ov-min0" data-phase={stage.phase}>
        {body}
      </output>
    );
  }
  return (
    <button
      type="button"
      className="msg-stage msg-stage-toggle ov-fg-3 ov-min0"
      data-phase={stage.phase}
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {body}
    </button>
  );
}

function formatVisibleStageElapsed(
  phase: ThreadDeliveryStage["phase"],
  elapsedSec: number,
): string | null {
  const minElapsed = phase === "waking" ? 5 : 0;
  return elapsedSec >= minElapsed ? formatStageElapsed(elapsedSec) : null;
}

export function MessageDeliveryStage(props: {
  readonly stage: ThreadDeliveryStage;
  readonly resetKey?: string;
  readonly onPingAgain?: () => Promise<unknown>;
}): ReactElement {
  const { stage, resetKey = "", onPingAgain } = props;
  const [openKey, setOpenKey] = useState<string | null>(null);
  const hasSteps = Boolean(stage.steps?.length);
  const expanded = openKey === resetKey;
  const toggle = () =>
    setOpenKey((prev) => (prev === resetKey ? null : resetKey));
  const elapsedSec = useLiveElapsedSeconds(stage.sinceMs);
  const elapsedLabel = formatVisibleStageElapsed(stage.phase, elapsedSec);

  const line =
    stage.phase === "sent" ? (
      <SentDeliveryStage
        sinceMs={stage.sinceMs}
        elapsedSec={elapsedSec}
        elapsedLabel={elapsedLabel}
        hasSteps={hasSteps}
        expanded={expanded}
        onToggle={hasSteps ? toggle : undefined}
        onPingAgain={onPingAgain}
      />
    ) : (
      <ActiveStageLine
        stage={stage}
        elapsedLabel={elapsedLabel}
        hasSteps={hasSteps}
        expanded={expanded}
        onToggle={toggle}
      />
    );

  if (!hasSteps) return line;
  return (
    <div className="msg-stage-wrap ov-col ov-min0">
      {line}
      <StageStepsDrawer open={expanded} steps={stage.steps} />
    </div>
  );
}

export function ThreadRunErrorRow(props: {
  readonly message: string;
}): ReactElement {
  return (
    <div className="inline-error ov-split ov-fg ov-gap-8" role="alert">
      <span>{props.message}</span>
    </div>
  );
}

export function ThreadWorkingRow(props: {
  readonly statusText: string;
  readonly sinceMs?: number | null;
  readonly rowClassName?: string;
  readonly whoClassName?: string;
  readonly iconClassName?: string;
}): ReactElement {
  const elapsedSec = useLiveElapsedSeconds(props.sinceMs ?? null);
  const elapsedLabel = formatStageElapsed(elapsedSec);
  return (
    <div
      className={props.rowClassName ?? "msg ov-msg agent"}
      data-working-row="true"
    >
      <div className={props.whoClassName ?? "who ov-who"}>
        <Sparkles
          size={13}
          className={props.iconClassName}
          aria-hidden="true"
        />
        <b>Agent</b>
      </div>
      <div className="working-line ov-split ov-min0 ov-gap-8">
        <span className="working ov-truncate">{props.statusText}</span>
        {elapsedLabel && (
          <span className="working-age ov-num ov-fg-3 ov-fixed">
            {elapsedLabel}
          </span>
        )}
      </div>
    </div>
  );
}

export function ThreadNewReplyPill(props: {
  readonly visible: boolean;
  readonly sticky?: boolean;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <div
      className={
        props.sticky ? "thread-jump-wrap is-sticky" : "thread-jump-wrap"
      }
      data-visible={props.visible ? "true" : undefined}
      aria-hidden={!props.visible}
    >
      <button
        type="button"
        className="thread-jump-pill ov-inline ov-fg ov-gap-5"
        tabIndex={props.visible ? 0 : -1}
        onClick={props.onClick}
      >
        <ArrowDown size={12} aria-hidden="true" />
        <span>New reply</span>
      </button>
    </div>
  );
}

function StalledWaitingBar(props: {
  readonly sinceMs: number;
  readonly resetKey: string;
  readonly onPing?: () => Promise<unknown>;
}): ReactElement {
  const elapsedSec = useLiveElapsedSeconds(props.sinceMs);
  const quiet = formatQuietDuration(
    new Date(props.sinceMs).toISOString(),
    props.sinceMs + elapsedSec * 1000,
  );
  const label = quiet ? `${quiet} · No update yet` : "No update yet";
  return (
    <output className="msg-stalled-bar ov-split ov-gap-8" aria-live="polite">
      <span className="ov-inline ov-min0 ov-gap-6">
        <span className="status-dot is-warn" aria-hidden="true" />
        <span className="ov-truncate">{label}</span>
      </span>
      {props.onPing && (
        <StagePingButton key={props.resetKey} onPing={props.onPing} />
      )}
    </output>
  );
}

function shouldShowDeliveryStage(
  stage: ThreadDeliveryStage | null,
  hasStalledBar: boolean,
): stage is ThreadDeliveryStage {
  if (!stage) return false;
  return (
    !hasStalledBar || stage.phase !== "sent" || Boolean(stage.steps?.length)
  );
}

function WorkbenchStageFooterContent(props: {
  readonly deliveryStage: ThreadDeliveryStage | null;
  readonly lastAuthor?: "reviewer" | "agent";
  readonly stalledSinceMs?: number;
  readonly resetKey: string;
  readonly onPingAgain?: () => Promise<unknown>;
}): ReactElement | null {
  const { deliveryStage, lastAuthor, stalledSinceMs, resetKey, onPingAgain } =
    props;
  const stalledBar =
    stalledSinceMs === undefined ? null : (
      <StalledWaitingBar
        sinceMs={stalledSinceMs}
        resetKey={resetKey}
        onPing={onPingAgain}
      />
    );
  if (deliveryStage?.phase === "working" && lastAuthor !== "reviewer") {
    return (
      <>
        <ThreadWorkingRow
          statusText={deliveryStage.label}
          sinceMs={deliveryStage.sinceMs}
          rowClassName="cw-msg ov-msg is-agent"
          whoClassName="cw-msg-who ov-who"
          iconClassName="cw-agent-ic"
        />
        {stalledBar}
      </>
    );
  }
  const showStage = shouldShowDeliveryStage(
    deliveryStage,
    stalledSinceMs !== undefined,
  );
  if (!showStage) return stalledBar;
  return (
    <>
      <div className="cw-msg-stage-row ov-row">
        <MessageDeliveryStage
          stage={deliveryStage}
          resetKey={resetKey}
          onPingAgain={stalledBar ? undefined : onPingAgain}
        />
      </div>
      {stalledBar}
    </>
  );
}

export function WorkbenchThreadFooter(props: {
  readonly threadId: string;
  readonly targetId: string;
  readonly lastMessageId?: string;
  readonly lastAuthor?: "reviewer" | "agent";
  readonly undelivered?: {
    readonly id: string;
    readonly delivery: DeliveryReceipt;
  };
  readonly runError?: string;
  readonly deliveryStage: ThreadDeliveryStage | null;
  readonly stalledSinceMs?: number;
  readonly onRetryWake?: RetryWake;
  readonly onPingRun?: (
    runId: string,
    targetId?: string,
  ) => Promise<void> | void;
}): ReactElement | null {
  const { undelivered, onRetryWake, onPingRun } = props;
  if (undelivered) {
    return (
      <WakeDeliveryBanner
        receipt={undelivered.delivery}
        retryTarget={{
          targetKind: "thread",
          targetId: props.threadId,
          messageId: undelivered.id,
          artifactId: props.targetId,
        }}
        onRetryWake={onRetryWake}
      />
    );
  }
  if (props.runError) return <ThreadRunErrorRow message={props.runError} />;
  const onPingAgain = onPingRun
    ? () =>
        Promise.resolve(onPingRun(`thread:${props.threadId}`, props.targetId))
    : undefined;
  return (
    <WorkbenchStageFooterContent
      deliveryStage={props.deliveryStage}
      lastAuthor={props.lastAuthor}
      stalledSinceMs={props.stalledSinceMs}
      resetKey={`${props.threadId}:${props.lastMessageId ?? ""}`}
      onPingAgain={onPingAgain}
    />
  );
}
