import type { ReactElement } from "react";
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
import type { LiveClockSnapshot } from "../state/liveClock.ts";
import { canShowWakeRetry, useRunAction } from "../state/runStatus.ts";
import { formatQuietDuration } from "../state/storeUtils.ts";
import type { WakeRetryRequest } from "../transport.ts";
import type { SheetHandlers } from "./useSheetHandlers.ts";
import {
  isStalledWaitingItem,
  resolveWaitingLastActivityMs,
} from "./workbenchItems.ts";
import { isDeliveryFailedItem, type WorkbenchItem } from "./workbenchModel.ts";
import { isAnswerOnlyItem } from "./WorkbenchPaneHeader.tsx";

interface RowDeliveryWarning {
  readonly label: string;
  readonly retryTarget: WakeRetryRequest;
}

function resolveDeliveryWarning(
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

interface RowWarningAction {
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
  readonly clock: LiveClockSnapshot;
  readonly onRetryWake?: (req: WakeRetryRequest) => Promise<unknown> | void;
  readonly onPingRun?: (
    runId: string,
    targetId?: string,
  ) => Promise<void> | void;
}): RowWarningAction | null {
  const delivery = canShowWakeRetry(opts.clock)
    ? resolveDeliveryWarning(opts.item)
    : null;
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
    !isStalledWaitingItem(opts.item, {
      feedback: opts.feedback,
      staleRunMinutes: opts.staleRunMinutes,
      nowMs: opts.clock.nowMs,
      staleAllowed: opts.clock.staleAllowed,
    })
  ) {
    return null;
  }
  const lastMs = resolveWaitingLastActivityMs(opts.item, opts.feedback);
  const quiet = formatQuietDuration(
    new Date(lastMs).toISOString(),
    opts.clock.nowMs,
  );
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

interface RowWarningTrigger {
  readonly kind: "ping" | "retry";
  readonly label: string;
  readonly disabled: boolean;
  readonly icon: (size: number) => ReactElement;
  readonly trigger: () => void;
}

function resolveWarningIcon(
  kind: "ping" | "retry",
  done: boolean,
  size: number,
): ReactElement {
  if (done) return <Check size={size} />;
  return kind === "ping" ? <Radio size={size} /> : <RotateCw size={size} />;
}

function resolveWarningLabel(
  warning: RowWarningAction,
  action: { readonly busy: boolean; readonly done: boolean },
): string {
  if (action.busy) return warning.buttonBusy;
  if (action.done && warning.buttonDone) return warning.buttonDone;
  return warning.buttonIdle;
}

export function useRowWarningTrigger(
  warning: RowWarningAction | null,
): RowWarningTrigger | null {
  const action = useRunAction({
    kind: warning?.kind ?? "ping",
    run: warning?.available ? warning.run : undefined,
    holdDone: Boolean(warning?.buttonDone),
  });
  if (!warning || !warning.available) return null;
  return {
    kind: warning.kind,
    label: resolveWarningLabel(warning, action),
    disabled: action.busy || action.done,
    icon: (size: number) => resolveWarningIcon(warning.kind, action.done, size),
    trigger: () => action.trigger(),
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
