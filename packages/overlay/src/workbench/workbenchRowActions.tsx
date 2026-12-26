import { type ReactElement, useState } from "react";
import { Check, Pin } from "lucide-react";
import { formatQuietDuration } from "../state/storeUtils.ts";
import type { WakeRetryRequest } from "../transport.ts";
import {
  isStalledWaitingItem,
  resolveWaitingLastActivityMs,
} from "./workbenchItems.ts";
import { isDeliveryFailedItem, type WorkbenchItem } from "./workbenchModel.ts";
import { keepSearchFocus } from "./workbenchStore.ts";

export interface RowDeliveryWarning {
  readonly label: string;
  readonly retryTarget: WakeRetryRequest;
}

export function resolveDeliveryWarning(
  item: WorkbenchItem,
): RowDeliveryWarning | null {
  if (!isDeliveryFailedItem(item) || item.kind !== "thread") return null;
  const last = item.messages.at(-1);
  if (!last) return null;
  return {
    label:
      last.delivery?.state === "wake_unavailable"
        ? "Agent not connected"
        : "Couldn't reach agent",
    retryTarget: {
      targetKind: "thread",
      targetId: item.threadId,
      messageId: last.id,
      artifactId: item.targetId,
    },
  };
}

export function WorkbenchRowMarks(props: {
  readonly resolved: boolean;
  readonly pinned: boolean;
}): ReactElement {
  return (
    <>
      {props.resolved && (
        <Check size={11} className="cw-resolved-ic" aria-label="Resolved" />
      )}
      {props.pinned && (
        <Pin size={11} className="cw-pin-ic" aria-label="Pinned" />
      )}
    </>
  );
}

export interface RowWarningAction {
  readonly label: string;
  readonly buttonIdle: string;
  readonly buttonBusy: string;
  readonly buttonDone?: string;
  readonly run: () => Promise<unknown>;
}

export function resolveRowWarningAction(opts: {
  readonly item: WorkbenchItem;
  readonly view: string;
  readonly feedback: Parameters<typeof resolveWaitingLastActivityMs>[1];
  readonly staleRunMinutes: number;
  readonly onRetryWake?: (req: WakeRetryRequest) => Promise<unknown> | void;
  readonly onPingRun?: (
    runId: string,
    targetId?: string,
  ) => Promise<void> | void;
}): RowWarningAction | null {
  const delivery = resolveDeliveryWarning(opts.item);
  if (delivery) {
    return {
      label: delivery.label,
      buttonIdle: "Retry",
      buttonBusy: "Retrying…",
      run: () => Promise.resolve(opts.onRetryWake?.(delivery.retryTarget)),
    };
  }
  if (
    opts.view !== "waiting" ||
    opts.item.kind !== "thread" ||
    !isStalledWaitingItem(opts.item, opts)
  ) {
    return null;
  }
  const lastMs = resolveWaitingLastActivityMs(opts.item, opts.feedback);
  const quiet = formatQuietDuration(new Date(lastMs).toISOString(), Date.now());
  const { threadId, targetId } = opts.item;
  return {
    label: quiet ? `${quiet} · No update yet` : "No update yet",
    buttonIdle: "Ping",
    buttonBusy: "Pinging…",
    buttonDone: "Pinged",
    run: () =>
      Promise.resolve(opts.onPingRun?.(`thread:${threadId}`, targetId)),
  };
}

type ActionButtonPhase = "idle" | "busy" | "done";

function resolveActionButtonLabel(
  action: RowWarningAction,
  phase: ActionButtonPhase,
): string {
  if (phase === "busy") return action.buttonBusy;
  if (phase === "done" && action.buttonDone) return action.buttonDone;
  return action.buttonIdle;
}

export function RowActionButton(props: {
  readonly action: RowWarningAction;
}): ReactElement {
  const { action } = props;
  const [phase, setPhase] = useState<ActionButtonPhase>("idle");
  const label = resolveActionButtonLabel(action, phase);
  return (
    <button
      type="button"
      className="cw-row-retry-btn inline-warn-btn ov-fixed"
      disabled={phase !== "idle"}
      onMouseDown={keepSearchFocus}
      onClick={(ev) => {
        ev.stopPropagation();
        if (phase !== "idle") return;
        setPhase("busy");
        void action.run().then(
          () => setPhase(action.buttonDone ? "done" : "idle"),
          () => setPhase("idle"),
        );
      }}
    >
      {label}
    </button>
  );
}
