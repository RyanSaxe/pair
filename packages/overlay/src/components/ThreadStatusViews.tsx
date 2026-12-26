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
      <span className="status-dot is-accent is-pulse" aria-hidden="true" />
    );
  }
  if (props.status === "error") {
    return <span className="status-dot is-danger" aria-hidden="true" />;
  }
  return (
    <Check size={11} className="msg-step-done ov-fixed" aria-hidden="true" />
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
      <ol className="msg-steps ov-col" aria-label="Status updates">
        {value.map((step) => (
          <li
            key={`${step.at}:${step.text}`}
            className="msg-step ov-row ov-gap-6"
          >
            <StageStepDot status={step.status} />
            <span className="msg-step-text ov-fg-2 ov-fill">{step.text}</span>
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
    <>
      {delayed ? (
        <span className="status-dot is-warn" aria-hidden="true" />
      ) : (
        <Check size={12} className="msg-stage-check" aria-hidden="true" />
      )}
      <span className="ov-fixed">Sent</span>
      <span aria-hidden="true">·</span>
      {!delayed && (
        <span className="status-dot is-accent is-pulse" aria-hidden="true" />
      )}
      <span className={delayed ? "msg-stage-text" : "msg-stage-text working"}>
        Waiting for agent
      </span>
      {elapsedLabel && (
        <span className="msg-stage-age ov-num ov-fixed">· {elapsedLabel}</span>
      )}
      {hasSteps && <StageChevron expanded={expanded} />}
    </>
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
      className="msg-ack msg-stage ov-inline ov-fg-3 ov-gap-5 ov-min0"
      data-phase="sent"
      data-delayed={delayed ? "true" : undefined}
    >
      {hasSteps && onToggle ? (
        <button
          type="button"
          className="msg-stage-toggle ov-inline ov-fg-3 ov-gap-5 ov-min0"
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
    <>
      <StageGlyph phase={stage.phase} />
      <span
        className={
          stage.phase === "working"
            ? "msg-stage-text working"
            : "msg-stage-text"
        }
      >
        {stage.label}
      </span>
      {elapsedLabel && (
        <span className="msg-stage-age ov-num ov-fixed">· {elapsedLabel}</span>
      )}
      {hasSteps && <StageChevron expanded={expanded} />}
    </>
  );
  if (!hasSteps) {
    return (
      <output
        className="msg-stage ov-inline ov-fg-3 ov-gap-5 ov-min0"
        data-phase={stage.phase}
      >
        {body}
      </output>
    );
  }
  return (
    <button
      type="button"
      className="msg-stage msg-stage-toggle ov-inline ov-fg-3 ov-gap-5 ov-min0"
      data-phase={stage.phase}
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {body}
    </button>
  );
}

export function MessageDeliveryStage(props: {
  readonly stage: ThreadDeliveryStage;
  readonly onPingAgain?: () => Promise<unknown>;
  readonly expanded?: boolean;
  readonly onToggleExpanded?: () => void;
}): ReactElement {
  const { stage, onPingAgain, onToggleExpanded } = props;
  const [localOpen, setLocalOpen] = useState(false);
  const hasSteps = Boolean(stage.steps?.length);
  const controlled = onToggleExpanded !== undefined;
  const expanded = controlled ? Boolean(props.expanded) : localOpen;
  const toggle = controlled
    ? onToggleExpanded
    : () => setLocalOpen((prev) => !prev);
  const elapsedSec = useLiveElapsedSeconds(stage.sinceMs);
  const minElapsed = stage.phase === "waking" ? 5 : 1;
  const elapsedLabel =
    elapsedSec >= minElapsed ? formatStageElapsed(elapsedSec) : null;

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

  if (controlled || !hasSteps) return line;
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
  readonly turnKey?: string;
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
      data-turn-key={props.turnKey}
      data-turn-state={props.turnKey ? "working" : undefined}
    >
      <div className={props.whoClassName ?? "who ov-who"}>
        <Sparkles
          size={13}
          className={props.iconClassName}
          aria-hidden="true"
        />
        <b>Agent</b>
      </div>
      <div className="working-line ov-inline ov-min0">
        <span className="working ov-truncate">{props.statusText}</span>
        {elapsedLabel && (
          <span className="working-age ov-num ov-fg-3 ov-fixed">
            {"\u00a0·\u00a0"}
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

export function WorkbenchThreadFooter(props: {
  readonly threadId: string;
  readonly targetId: string;
  readonly lastAuthor?: "reviewer" | "agent";
  readonly undelivered?: {
    readonly id: string;
    readonly delivery: DeliveryReceipt;
  };
  readonly runError?: string;
  readonly deliveryStage: ThreadDeliveryStage | null;
  readonly onRetryWake?: RetryWake;
  readonly onPingRun?: (
    runId: string,
    targetId?: string,
  ) => Promise<void> | void;
}): ReactElement | null {
  const { undelivered, deliveryStage, onRetryWake, onPingRun } = props;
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
  if (deliveryStage?.phase === "working" && props.lastAuthor !== "reviewer") {
    return (
      <ThreadWorkingRow
        statusText={deliveryStage.label}
        sinceMs={deliveryStage.sinceMs}
        rowClassName="cw-msg ov-msg is-agent"
        whoClassName="cw-msg-who ov-who"
        iconClassName="cw-agent-ic"
      />
    );
  }
  if (!deliveryStage) return null;
  const onPingAgain = onPingRun
    ? () =>
        Promise.resolve(onPingRun(`thread:${props.threadId}`, props.targetId))
    : undefined;
  return (
    <div className="cw-msg-stage-row ov-row">
      <MessageDeliveryStage stage={deliveryStage} onPingAgain={onPingAgain} />
    </div>
  );
}
