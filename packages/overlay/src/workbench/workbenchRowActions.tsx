import { type ReactElement, useState } from "react";
import { Check, Pin, Radio, RotateCw } from "lucide-react";
import { formatQuietDuration } from "../state/storeUtils.ts";
import type { WakeRetryRequest } from "../transport.ts";
import {
  isStalledWaitingItem,
  resolveWaitingLastActivityMs,
} from "./workbenchItems.ts";
import { isDeliveryFailedItem, type WorkbenchItem } from "./workbenchModel.ts";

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
  readonly kind: "ping" | "retry";
  readonly label: string;
  readonly buttonIdle: string;
  readonly buttonBusy: string;
  readonly buttonDone?: string;
  readonly available: boolean;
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
      kind: "retry",
      label: delivery.label,
      buttonIdle: "Retry",
      buttonBusy: "Retrying…",
      available: Boolean(opts.onRetryWake),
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
    kind: "ping",
    label: quiet ? `${quiet} · No update yet` : "No update yet",
    buttonIdle: "Ping",
    buttonBusy: "Pinging…",
    buttonDone: "Pinged",
    available: Boolean(opts.onPingRun),
    run: () =>
      Promise.resolve(opts.onPingRun?.(`thread:${threadId}`, targetId)),
  };
}

type ActionButtonPhase = "idle" | "busy" | "done";

export interface RowWarningTrigger {
  readonly kind: "ping" | "retry";
  readonly label: string;
  readonly disabled: boolean;
  readonly icon: (size: number) => ReactElement;
  readonly trigger: () => void;
}

export function useRowWarningTrigger(
  warning: RowWarningAction | null,
): RowWarningTrigger | null {
  const [phase, setPhase] = useState<ActionButtonPhase>("idle");
  if (!warning || !warning.available) return null;
  let label = warning.buttonIdle;
  if (phase === "busy") label = warning.buttonBusy;
  else if (phase === "done" && warning.buttonDone) label = warning.buttonDone;
  return {
    kind: warning.kind,
    label,
    disabled: phase !== "idle",
    icon: (size: number) => {
      if (phase === "done") return <Check size={size} />;
      return warning.kind === "ping" ? (
        <Radio size={size} />
      ) : (
        <RotateCw size={size} />
      );
    },
    trigger: () => {
      if (phase !== "idle") return;
      setPhase("busy");
      void warning.run().then(
        () => setPhase(warning.buttonDone ? "done" : "idle"),
        () => setPhase("idle"),
      );
    },
  };
}
