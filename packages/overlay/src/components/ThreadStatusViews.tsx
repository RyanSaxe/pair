import { type ReactElement } from "react";
import { ArrowDown, Check, Sparkles } from "lucide-react";
import type { DeliveryReceipt } from "@ryansaxe/pair-protocol/overlay-types";
import {
  formatStageElapsed,
  type ThreadDeliveryStage,
  useLiveElapsedSeconds,
} from "../store/optimisticFeedback.ts";
import { type RetryWake, WakeDeliveryBanner } from "./OverlayControls.tsx";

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

export function MessageDeliveryStage(props: {
  readonly stage: ThreadDeliveryStage;
}): ReactElement {
  const { stage } = props;
  const elapsedSec = useLiveElapsedSeconds(stage.sinceMs);
  const showElapsed =
    stage.phase === "waking" ? elapsedSec >= 5 : elapsedSec >= 1;
  const elapsedLabel = showElapsed ? formatStageElapsed(elapsedSec) : null;
  const isSent = stage.phase === "sent";
  const isWorking = stage.phase === "working";
  return (
    <output
      className={
        isSent
          ? "msg-ack msg-stage ov-inline ov-fg-3 ov-gap-4 ov-min0"
          : "msg-stage ov-inline ov-fg-3 ov-gap-5 ov-min0"
      }
      data-phase={stage.phase}
    >
      <StageGlyph phase={stage.phase} />
      <span className={isWorking ? "msg-stage-text working" : "msg-stage-text"}>
        {stage.label}
      </span>
      {elapsedLabel && (
        <span className="msg-stage-age ov-num ov-fixed">· {elapsedLabel}</span>
      )}
    </output>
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
}): ReactElement | null {
  const { undelivered, deliveryStage } = props;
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
        onRetryWake={props.onRetryWake}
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
  return (
    <div className="cw-msg-stage-row ov-row">
      <MessageDeliveryStage stage={deliveryStage} />
    </div>
  );
}
