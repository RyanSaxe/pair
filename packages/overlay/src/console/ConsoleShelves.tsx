import { type ReactElement, useRef } from "react";
import { X, ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import type { DeliveryReceipt } from "@ryansaxe/pair-protocol/overlay-types";
import { CopyActionButton } from "../components/OverlayControls.tsx";
import {
  MOTION_FOLD_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import { useLiveClock } from "../state/liveClock.ts";
import { canShowWakeRetry, useRunAction } from "../state/runStatus.ts";
import type { WakeRetryRequest } from "../transport.ts";
import type {
  StatusPillAction,
  StatusPillModel,
  StatusPillTone,
  StatusShelfItem,
} from "./statusTypes.ts";
import { useHeightFold } from "../hooks/surfaceMotion.ts";
import { useTrackedSlots } from "./consoleMachine.ts";
import type { PastRevisionConsoleInfo } from "../store/presentation.ts";
import { shelfItemKey, type ReplyShelfData } from "./consoleMachine.ts";

const SHELF_FOLD_MS = MOTION_FOLD_EXIT_MS;
const CHIP_CLASS = "tec-chip ov-center ov-fixed ov-nowrap ov-fg ov-gap-5";
const CHIP_TONE_CLASS: Readonly<Record<StatusPillTone, string>> = {
  accent: `${CHIP_CLASS} is-accent`,
  ok: `${CHIP_CLASS} is-ok`,
  warn: `${CHIP_CLASS} is-warn`,
  danger: CHIP_CLASS,
  neutral: CHIP_CLASS,
};

export function resolveChipClass(
  tone: StatusPillTone,
  opts?: { primary?: boolean; actionTone?: "accent" | "ok" | "neutral" },
): string {
  if (opts?.primary) {
    return tone === "danger"
      ? `${CHIP_CLASS} is-danger`
      : `${CHIP_CLASS} is-primary`;
  }
  if (opts?.actionTone === "accent") {
    return `${CHIP_CLASS} is-accent`;
  }
  if (opts?.actionTone === "ok") {
    return `${CHIP_CLASS} is-ok`;
  }
  return CHIP_TONE_CLASS[tone];
}

export const hasInlineChips = (item: StatusShelfItem): boolean =>
  Boolean(
    item.retryTarget || item.copyText || (item.actionLabel && item.action),
  );

/** The calm label with its elapsed time apart, or the pill's short text. */
export const readPillLabel = (status: StatusPillModel) =>
  status.calmLabel
    ? { label: status.calmLabel, meta: status.elapsedText }
    : { label: status.shortText ?? status.text, meta: undefined };

export interface ConsoleItemActions {
  readonly onStatusAction: (action: StatusPillAction) => void;
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
  readonly onCopyFallback: (text: string) => void;
}

export function StatusPips(props: {
  readonly busy?: boolean;
  readonly tone: StatusPillTone;
}): ReactElement {
  return (
    <span
      className={props.busy ? "tec-dot ov-fixed is-busy" : "tec-dot ov-fixed"}
      data-tone={props.tone}
      aria-hidden="true"
    />
  );
}

/** Hairline that empties while a timed notice is on screen. */
export function DrainRail(props: {
  readonly item: StatusShelfItem;
}): ReactElement {
  const { item } = props;
  return (
    <div className="tec-rail is-draining is-active" aria-hidden="true">
      <div
        key={`${item.tone}:${item.text}:${item.drainDurationMs}`}
        className="tec-fill is-draining"
        data-tone={item.tone}
        style={{ animationDuration: `${item.drainDurationMs}ms` }}
      />
    </div>
  );
}

export function FoldShelf<T>(props: {
  readonly value: T | null;
  readonly className?: string;
  readonly animateOnMount?: boolean;
  readonly onExited?: () => void;
  readonly render: (value: T) => ReactElement;
}): ReactElement | null {
  const { mounted, open, value } = useFoldPresence(props.value, SHELF_FOLD_MS, {
    animateOnMount: props.animateOnMount,
    onExited: props.onExited,
  });
  const shellRef = useRef<HTMLDivElement | null>(null);
  useHeightFold(shellRef, { mounted, open, ms: SHELF_FOLD_MS });

  if (!mounted || value === null) return null;
  const shelfClass = props.className
    ? `tec-fold-shelf ${props.className}`
    : "tec-fold-shelf";
  return (
    <div
      ref={shellRef}
      className={shelfClass}
      data-open={open ? "true" : "false"}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
    >
      <div className="tec-fold-shelf-inner">{props.render(value)}</div>
    </div>
  );
}

function RetryChip(props: {
  readonly target: WakeRetryRequest;
  readonly tone: StatusPillTone;
  readonly onRetryWake: ConsoleItemActions["onRetryWake"];
}): ReactElement | null {
  const clock = useLiveClock();
  const action = useRunAction({
    kind: "retry",
    run: () => props.onRetryWake(props.target),
  });
  if (!canShowWakeRetry(clock)) return null;
  return (
    <button
      type="button"
      className={resolveChipClass(props.tone)}
      disabled={action.busy}
      onClick={action.trigger}
    >
      {action.busy ? "Retrying…" : "Retry"}
    </button>
  );
}

function ActionChip(props: {
  readonly item: StatusShelfItem;
  readonly onStatusAction: ConsoleItemActions["onStatusAction"];
}): ReactElement | null {
  const { item, onStatusAction } = props;
  if (!item.actionLabel || !item.action) return null;
  const { action } = item;
  return (
    <button
      type="button"
      className={resolveChipClass(item.tone, {
        primary: item.actionTone === "accent" && item.tone === "danger",
        actionTone: item.actionTone,
      })}
      onClick={() => onStatusAction(action)}
    >
      {item.actionLabel}
    </button>
  );
}

export function StatusActionButtons(props: {
  readonly item: StatusShelfItem;
  readonly actions: ConsoleItemActions;
}): ReactElement {
  const { item, actions } = props;
  const dismissKey = actions.onDismissWake ? item.dismissKey : undefined;
  return (
    <>
      {item.retryTarget && (
        <RetryChip
          target={item.retryTarget}
          tone={item.tone}
          onRetryWake={actions.onRetryWake}
        />
      )}
      {item.copyText && (
        <CopyActionButton
          text={item.copyText}
          label={item.copyLabel ?? "Copy"}
          className={resolveChipClass(item.tone, {
            primary: item.tone === "danger",
          })}
          iconSize={12}
          showIdleIcon
          onFallback={item.copyFallback ? actions.onCopyFallback : undefined}
        />
      )}
      <ActionChip item={item} onStatusAction={actions.onStatusAction} />
      {dismissKey && actions.onDismissWake && (
        <button
          type="button"
          className="tec-ic-btn ov-glyph ov-fg-2"
          aria-label="Dismiss notice"
          onClick={() => actions.onDismissWake?.(dismissKey)}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </>
  );
}

export function CopyFallbackPanel(props: {
  readonly text: string;
  readonly onClose: () => void;
}): ReactElement {
  return (
    <section
      className="tec-drawer ov-fixed ov-min0 ov-gap-2"
      aria-label="Copy fallback"
    >
      <div className="tec-offline-body">
        <p className="tec-drawer-empty ov-fg-2">
          Clipboard access is unavailable on this origin. Select and copy:
        </p>
        <textarea
          readOnly
          rows={3}
          className="tec-copy-fallback-area ov-fg"
          value={props.text}
          onFocus={(ev) => ev.currentTarget.select()}
        />
        <div className="tec-drawer-ft ov-gap-8">
          <button
            type="button"
            className="tec-chip ov-center ov-fixed ov-nowrap ov-fg ov-gap-5"
            onClick={props.onClose}
          >
            Close
          </button>
        </div>
      </div>
    </section>
  );
}

function ShelfRow(props: {
  readonly item: StatusShelfItem;
  readonly actions: ConsoleItemActions;
}): ReactElement {
  const { item } = props;
  return (
    <div className="tec-shelf ov-split ov-fixed ov-gap-8" data-tone={item.tone}>
      <div className="tec-left ov-row ov-min0 ov-gap-8">
        <span
          className={
            item.busy ? "tec-dot ov-fixed is-busy" : "tec-dot ov-fixed"
          }
          data-tone={item.tone}
          aria-hidden="true"
        />
        <span
          className="tec-shelf-title ov-truncate ov-fg"
          title={item.shortText ? item.text : undefined}
        >
          {item.shortText ?? item.text}
        </span>
      </div>
      <div className="tec-actions ov-inline ov-fixed">
        <StatusActionButtons item={item} actions={props.actions} />
      </div>
      {item.drainDurationMs ? <DrainRail item={item} /> : null}
    </div>
  );
}

function RevisionStep(props: {
  readonly label: string;
  readonly href?: string | null;
  readonly icon: ReactElement;
  readonly onStatusAction: ConsoleItemActions["onStatusAction"];
}): ReactElement {
  const { href, onStatusAction } = props;
  return (
    <button
      type="button"
      className="tec-rev-step ov-glyph ov-fg-2"
      aria-label={props.label}
      disabled={!href}
      onClick={() => href && onStatusAction({ kind: "navigate_href", href })}
    >
      {props.icon}
    </button>
  );
}

function PastRevisionShelf(props: {
  readonly info: PastRevisionConsoleInfo;
  readonly solo: boolean;
  readonly onStatusAction: ConsoleItemActions["onStatusAction"];
}): ReactElement {
  const { info, solo, onStatusAction } = props;
  return (
    <div
      className={`tec-shelf ov-split ov-fixed ov-gap-8${solo ? " is-solo" : ""}`}
      data-tone="warn"
      data-past-revision="true"
    >
      <div className="tec-left ov-row ov-min0 ov-gap-6">
        <span
          className="tec-dot ov-fixed"
          data-tone="warn"
          aria-hidden="true"
        />
        <div className="ov-inline ov-fixed ov-gap-2">
          <RevisionStep
            label="Older version"
            href={info.prevHref}
            icon={<ChevronLeft size={14} aria-hidden="true" />}
            onStatusAction={onStatusAction}
          />
          <span className="tec-rev-label ov-num ov-nowrap ov-fg">
            v{info.currentRevision} of {info.latestRevision}
          </span>
          <RevisionStep
            label="Newer version"
            href={info.nextHref}
            icon={<ChevronRight size={14} aria-hidden="true" />}
            onStatusAction={onStatusAction}
          />
        </div>
        <span className="tec-rev-ro ov-truncate ov-fg-2">· Read only</span>
      </div>
      <div className="tec-actions ov-inline ov-fixed">
        <button
          type="button"
          className="tec-chip ov-center ov-fixed ov-nowrap ov-fg ov-gap-4 is-warn tec-rev-latest ov-num"
          aria-label={`Open latest v${info.latestRevision}`}
          onClick={() =>
            onStatusAction({ kind: "navigate_href", href: info.latestHref })
          }
        >
          <span>v{info.latestRevision}</span>
          <ArrowUpRight size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function SecondaryReplyShelf(props: {
  readonly reply: ReplyShelfData;
  readonly onStatusAction: ConsoleItemActions["onStatusAction"];
  readonly onDismiss: () => void;
}): ReactElement {
  const cleanLabel = props.reply.label.replace(/\s*↗\s*$/, "").trim();
  return (
    <div
      className="tec-shelf ov-split ov-fixed ov-gap-8"
      data-tone="accent"
      data-reply-shelf="true"
    >
      <div className="tec-left ov-row ov-min0 ov-gap-8">
        <span
          className="tec-dot ov-fixed"
          data-tone="accent"
          aria-hidden="true"
        />
        <span className="tec-shelf-title ov-truncate ov-fg">Agent replied</span>
      </div>
      <div className="tec-actions ov-inline ov-fixed">
        <div className="tec-fused-pill ov-inline" data-tone="accent">
          <button
            type="button"
            className="tec-fused-main ov-inline ov-nowrap ov-gap-4"
            onClick={() => props.onStatusAction(props.reply.action)}
          >
            <span>{cleanLabel}</span>
            <ArrowUpRight size={12} aria-hidden="true" />
          </button>
          <span className="tec-fused-sep ov-fixed" aria-hidden="true" />
          <button
            type="button"
            className="tec-fused-close ov-glyph"
            aria-label="Dismiss reply notice"
            onClick={props.onDismiss}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function ConsoleShelves(props: {
  readonly hasPrimary: boolean;
  readonly shelves: readonly StatusShelfItem[];
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly replyShelf: ReplyShelfData | null;
  readonly onDismissReply: (key: string) => void;
  readonly actions: ConsoleItemActions;
}): ReactElement {
  const { slots, activeByKey, prune } = useTrackedSlots(
    props.shelves,
    shelfItemKey,
  );
  return (
    <>
      <FoldShelf
        value={props.pastRevision}
        render={(info) => (
          <PastRevisionShelf
            info={info}
            solo={!props.hasPrimary}
            onStatusAction={props.actions.onStatusAction}
          />
        )}
      />
      <FoldShelf
        value={props.replyShelf}
        render={(reply) => (
          <SecondaryReplyShelf
            reply={reply}
            onStatusAction={props.actions.onStatusAction}
            onDismiss={() => props.onDismissReply(reply.key)}
          />
        )}
      />
      {slots.map((slot) => (
        <FoldShelf
          key={slot.key}
          value={activeByKey.get(slot.key) ?? null}
          animateOnMount={slot.animateOnMount}
          onExited={() => prune(slot.key)}
          render={(item) => <ShelfRow item={item} actions={props.actions} />}
        />
      ))}
    </>
  );
}
