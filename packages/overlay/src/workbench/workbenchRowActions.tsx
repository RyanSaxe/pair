import type { ReactElement } from "react";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  MailOpen,
  Pin,
  Radio,
  RotateCw,
  X,
} from "lucide-react";
import {
  HoverActionButton,
  type SwipeActionItem,
} from "../components/SwipeRow.tsx";
import {
  MOTION_MENU_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import type { LiveClockSnapshot } from "../state/liveClock.ts";
import {
  canShowWakeRetry,
  resolveStaleRunMinutes,
  useRunAction,
} from "../state/runStatus.ts";
import { formatQuietDuration } from "../state/storeUtils.ts";
import type { WakeRetryRequest } from "../transport.ts";
import {
  useWorkbenchContext,
  type WorkbenchContextValue,
} from "./useCommandSheet.ts";
import type { SheetHandlers } from "./useSheetHandlers.ts";
import {
  isStalledWaitingItem,
  resolveWaitingLastActivityMs,
} from "./workbenchItems.ts";
import {
  isDeliveryFailedItem,
  type WorkbenchItem,
  type WorkbenchThreadItem,
} from "./workbenchModel.ts";
import type { ThreadLiveState } from "./workbenchSnippets.ts";
import { keepSearchFocus } from "./workbenchStore.ts";
import { isAnswerOnlyItem } from "./WorkbenchPaneHeader.tsx";

export function hasHeaderMatchNav(ctx: WorkbenchContextValue): boolean {
  return (
    !ctx.isNarrow &&
    ctx.paneVisible &&
    ctx.model.state.matchTotal > 0 &&
    Boolean(ctx.onStepMatch)
  );
}

export function SearchClearButton(props: {
  readonly visible: boolean;
}): ReactElement | null {
  const { props: sheet, handlers } = useWorkbenchContext();
  if (!props.visible) return null;
  return (
    <span className="cw-q-clear-wrap ov-inline ov-fixed">
      <button
        type="button"
        className="cw-q-clear ov-glyph ov-fg-3"
        tabIndex={-1}
        aria-label="Clear search"
        data-tip="Clear search"
        onMouseDown={keepSearchFocus}
        onClick={() => {
          sheet.workbenchStore.dispatch({
            type: "set_query",
            query: "",
            caret: 0,
          });
          handlers.focusSearch();
        }}
      >
        <X size={13} aria-hidden="true" />
      </button>
      <span className="cw-q-clear-sep ov-fixed" aria-hidden="true" />
    </span>
  );
}

export function MatchStepButtons(props: {
  readonly className: string;
  readonly iconSize: number;
  readonly disabled?: boolean;
  readonly keepFocus?: boolean;
  readonly withShortcutTip?: boolean;
  readonly onStep?: (delta: -1 | 1) => void;
}): ReactElement {
  return (
    <>
      {([-1, 1] as const).map((delta) => {
        const label = delta < 0 ? "Previous match" : "Next match";
        return (
          <button
            key={delta}
            type="button"
            className={props.className}
            aria-label={label}
            data-tip={
              props.withShortcutTip
                ? `${label} (Ctrl+${delta < 0 ? "P" : "N"})`
                : undefined
            }
            disabled={props.disabled}
            onMouseDown={props.keepFocus ? keepSearchFocus : undefined}
            onClick={() => props.onStep?.(delta)}
          >
            {delta < 0 ? (
              <ChevronUp size={props.iconSize} aria-hidden="true" />
            ) : (
              <ChevronDown size={props.iconSize} aria-hidden="true" />
            )}
          </button>
        );
      })}
    </>
  );
}

export function WorkbenchMatchNav(props: {
  readonly visible: boolean;
}): ReactElement | null {
  const { model, onStepMatch } = useWorkbenchContext();
  const { matchTotal, matchIndex } = model.state;
  const presence = useFoldPresence(
    props.visible ? { matchTotal, matchIndex } : null,
    MOTION_MENU_EXIT_MS,
    { animateOnMount: true },
  );
  if (!presence.mounted || !presence.value || !onStepMatch) return null;
  const active = presence.value;
  return (
    <div
      className="cw-match-nav ov-inline ov-fixed ov-fg-2"
      aria-label="Search matches"
      data-open={presence.open ? "true" : "false"}
      aria-hidden={!props.visible || undefined}
      inert={!props.visible || undefined}
    >
      <span className="cw-match-count ov-num ov-nowrap ov-fg-3">
        <span className="ov-fg">{active.matchIndex + 1}</span>
        <span className="cw-match-sep-ch">/</span>
        <span>{active.matchTotal}</span>
      </span>
      <span className="cw-match-div ov-fixed" aria-hidden="true" />
      <MatchStepButtons
        className="cw-match-btn ov-glyph ov-fg-2"
        iconSize={13}
        keepFocus
        withShortcutTip
        onStep={onStepMatch}
      />
    </div>
  );
}

export function resolveThreadStalledSinceMs(opts: {
  readonly item: WorkbenchThreadItem;
  readonly live: ThreadLiveState;
  readonly feedback: FeedbackState;
  readonly staleRunMinutes: number;
  readonly clock: LiveClockSnapshot;
}): number | undefined {
  if (
    !opts.clock.staleAllowed ||
    opts.live.unsent.length > 0 ||
    opts.live.undelivered ||
    opts.live.runError
  ) {
    return undefined;
  }
  return isStalledWaitingItem(opts.item, {
    feedback: opts.feedback,
    staleRunMinutes: resolveStaleRunMinutes(opts.staleRunMinutes, opts.clock),
    nowMs: opts.clock.nowMs,
    staleAllowed: opts.clock.staleAllowed,
  })
    ? resolveWaitingLastActivityMs(opts.item, opts.feedback)
    : undefined;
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
  const { item } = opts;
  if (item.kind !== "thread") return null;
  if (canShowWakeRetry(opts.clock) && isDeliveryFailedItem(item)) {
    const last = item.messages.at(-1);
    if (last) {
      return {
        kind: "retry",
        label:
          last.delivery?.state === "wake_unavailable"
            ? "Agent not connected"
            : "Couldn't reach agent",
        buttonIdle: "Retry",
        buttonBusy: "Retrying…",
        available: Boolean(opts.onRetryWake),
        run: () =>
          Promise.resolve(
            opts.onRetryWake?.({
              targetKind: "thread",
              targetId: item.threadId,
              messageId: last.id,
              artifactId: item.targetId,
            }),
          ),
      };
    }
  }
  if (
    opts.view !== "waiting" ||
    !isStalledWaitingItem(item, {
      feedback: opts.feedback,
      staleRunMinutes: opts.staleRunMinutes,
      nowMs: opts.clock.nowMs,
      staleAllowed: opts.clock.staleAllowed,
    })
  ) {
    return null;
  }
  const quiet = formatQuietDuration(
    new Date(resolveWaitingLastActivityMs(item, opts.feedback)).toISOString(),
    opts.clock.nowMs,
  );
  return {
    kind: "ping",
    label: quiet ? `${quiet} · No update yet` : "No update yet",
    buttonIdle: "Ping",
    buttonBusy: "Pinging…",
    buttonDone: "Pinged",
    available: Boolean(opts.onPingRun),
    run: () =>
      Promise.resolve(
        opts.onPingRun?.(`thread:${item.threadId}`, item.targetId),
      ),
  };
}

interface RowWarningTrigger {
  readonly kind: "ping" | "retry";
  readonly label: string;
  readonly disabled: boolean;
  readonly icon: (size: number) => ReactElement;
  readonly trigger: () => void;
}

function warningIcon(
  kind: "ping" | "retry",
  done: boolean,
  size: number,
): ReactElement {
  if (done) return <Check size={size} />;
  return kind === "ping" ? <Radio size={size} /> : <RotateCw size={size} />;
}

function warningLabel(
  warning: RowWarningAction,
  busy: boolean,
  done: boolean,
): string {
  if (busy) return warning.buttonBusy;
  if (done && warning.buttonDone) return warning.buttonDone;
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
  if (!warning?.available) return null;
  return {
    kind: warning.kind,
    label: warningLabel(warning, action.busy, action.done),
    disabled: action.busy || action.done,
    icon: (size) => warningIcon(warning.kind, action.done, size),
    trigger: () => action.trigger(),
  };
}

export type WorkbenchRowHandlers = Pick<
  SheetHandlers,
  "selectRow" | "activateItem" | "markItemRead" | "resolveThread" | "openItem"
>;

interface RowActionSpec {
  readonly key: string;
  readonly label: string;
  readonly ariaLabel: string;
  readonly tone?: SwipeActionItem["tone"];
  readonly icon: (size: number) => ReactElement;
  readonly hoverSize?: number;
  readonly disabled?: boolean;
  readonly onAction: () => void;
}

function listSharedRowActions(
  item: WorkbenchItem,
  handlers: WorkbenchRowHandlers,
  warningTrigger: RowWarningTrigger | null,
): RowActionSpec[] {
  const specs: RowActionSpec[] = [];
  if (warningTrigger) {
    specs.push({
      key: warningTrigger.kind,
      label: warningTrigger.label,
      ariaLabel: `${warningTrigger.label} ${item.title}`,
      tone: "warn",
      icon: warningTrigger.icon,
      disabled: warningTrigger.disabled,
      onAction: warningTrigger.trigger,
    });
  }
  if (item.unread) {
    specs.push({
      key: "read",
      label: "Mark read",
      ariaLabel: `Mark ${item.title} read`,
      tone: "accent",
      icon: (s) => <MailOpen size={s} />,
      onAction: () => handlers.markItemRead(item, { explicit: true }),
    });
  }
  if (item.kind === "thread" && !item.resolved) {
    specs.push({
      key: "resolve",
      label: "Resolve",
      ariaLabel: `Resolve ${item.title}`,
      tone: "ok",
      icon: (s) => <Check size={s} />,
      hoverSize: 14,
      onAction: () => handlers.resolveThread(item),
    });
  }
  return specs;
}

export function buildWorkbenchSwipeActions(
  item: WorkbenchItem,
  handlers: WorkbenchRowHandlers,
  warningTrigger: RowWarningTrigger | null,
): readonly SwipeActionItem[] {
  return listSharedRowActions(item, handlers, warningTrigger).map((a) => ({
    key: a.key,
    label: a.label,
    ariaLabel: a.ariaLabel,
    tone: a.tone ?? "neutral",
    icon: a.icon(15),
    disabled: a.disabled,
    onAction: a.onAction,
  }));
}

export function renderWorkbenchHoverActions(
  item: WorkbenchItem,
  handlers: WorkbenchRowHandlers,
  warningTrigger: RowWarningTrigger | null,
): ReactElement | null {
  const specs = listSharedRowActions(item, handlers, warningTrigger);
  if (!isAnswerOnlyItem(item)) {
    specs.push({
      key: "open",
      label: "Open",
      ariaLabel: `Open ${item.title}`,
      icon: (s) => <ArrowUpRight size={s} />,
      onAction: () => handlers.openItem(item),
    });
  }
  if (specs.length === 0) return null;
  return (
    <>
      {specs.map((a) => (
        <HoverActionButton
          key={a.key}
          label={a.ariaLabel}
          tip={a.label}
          icon={a.icon(a.hoverSize ?? 13)}
          disabled={a.disabled}
          preventFocusSteal
          onClick={a.onAction}
        />
      ))}
    </>
  );
}
