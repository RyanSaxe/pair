import { type ReactElement, useState } from "react";
import {
  ArrowUpRight,
  Check,
  MailOpen,
  Pin,
  Radio,
  RotateCw,
} from "lucide-react";
import {
  HoverActionButton,
  type SwipeActionItem,
} from "../components/SwipeRow.tsx";
import { formatQuietDuration } from "../state/storeUtils.ts";
import type { WakeRetryRequest } from "../transport.ts";
import type { SheetHandlers } from "./useSheetHandlers.ts";
import {
  isStalledWaitingItem,
  resolveWaitingLastActivityMs,
} from "./workbenchItems.ts";
import { isDeliveryFailedItem, type WorkbenchItem } from "./workbenchModel.ts";
import { isAnswerOnlyItem } from "./WorkbenchPaneHeader.tsx";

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

export type WorkbenchRowHandlers = Pick<
  SheetHandlers,
  "selectRow" | "activateItem" | "markItemRead" | "resolveThread" | "openItem"
>;

export function buildWorkbenchSwipeActions(
  item: WorkbenchItem,
  handlers: WorkbenchRowHandlers,
  warningTrigger: RowWarningTrigger | null,
): readonly SwipeActionItem[] {
  const actions: SwipeActionItem[] = [];
  if (warningTrigger) {
    actions.push({
      key: warningTrigger.kind,
      label: warningTrigger.label,
      ariaLabel: `${warningTrigger.label} ${item.title}`,
      tone: "warn",
      icon: warningTrigger.icon(15),
      disabled: warningTrigger.disabled,
      onAction: warningTrigger.trigger,
    });
  }
  if (item.unread) {
    actions.push({
      key: "read",
      label: "Mark read",
      ariaLabel: `Mark ${item.title} read`,
      tone: "accent",
      icon: <MailOpen size={15} />,
      onAction: () => handlers.markItemRead(item, { explicit: true }),
    });
  }
  if (item.kind === "thread" && !item.resolved) {
    actions.push({
      key: "resolve",
      label: "Resolve",
      ariaLabel: `Resolve ${item.title}`,
      tone: "ok",
      icon: <Check size={15} />,
      onAction: () => handlers.resolveThread(item),
    });
  }
  return actions;
}

export function renderWorkbenchHoverActions(
  item: WorkbenchItem,
  handlers: WorkbenchRowHandlers,
  warningTrigger: RowWarningTrigger | null,
): ReactElement | null {
  const canRead = item.unread;
  const canResolve = item.kind === "thread" && !item.resolved;
  const canOpen = !isAnswerOnlyItem(item);
  if (!warningTrigger && !canRead && !canResolve && !canOpen) return null;
  return (
    <>
      {warningTrigger && (
        <HoverActionButton
          label={`${warningTrigger.label} ${item.title}`}
          tip={warningTrigger.label}
          icon={warningTrigger.icon(13)}
          disabled={warningTrigger.disabled}
          preventFocusSteal
          onClick={warningTrigger.trigger}
        />
      )}
      {canRead && (
        <HoverActionButton
          label={`Mark ${item.title} read`}
          tip="Mark read"
          icon={<MailOpen size={13} />}
          preventFocusSteal
          onClick={() => handlers.markItemRead(item, { explicit: true })}
        />
      )}
      {canResolve && (
        <HoverActionButton
          label={`Resolve ${item.title}`}
          tip="Resolve"
          icon={<Check size={14} />}
          preventFocusSteal
          onClick={() => handlers.resolveThread(item)}
        />
      )}
      {canOpen && (
        <HoverActionButton
          label={`Open ${item.title}`}
          tip="Open"
          icon={<ArrowUpRight size={13} />}
          preventFocusSteal
          onClick={() => handlers.openItem(item)}
        />
      )}
    </>
  );
}
