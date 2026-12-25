/**
 * Console building blocks shared by the primary row, shelves, and drawer:
 * status dot, folding wrapper, draining rail, action chips, and copy fallback.
 */
import type { ReactElement } from "react";
import { useState } from "react";
import { X } from "lucide-react";
import type { DeliveryReceipt } from "@ryansaxe/pair-protocol/overlay-types";
import { CopyActionButton } from "../components/OverlayControls.tsx";
import { useFoldPresence } from "../hooks/surfaceMotion.ts";
import type { WakeRetryRequest } from "../transport.ts";
import type {
  StatusPillAction,
  StatusPillModel,
  StatusPillTone,
  StatusShelfItem,
} from "./statusTypes.ts";

const SHELF_FOLD_MS = 190;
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
}): ReactElement | null {
  if (props.busy) return null;
  return (
    <span
      className="tec-dot ov-fixed"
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
  readonly animateOnMount?: boolean;
  readonly onExited?: () => void;
  readonly render: (value: T) => ReactElement;
}): ReactElement | null {
  const { mounted, open, value } = useFoldPresence(props.value, SHELF_FOLD_MS, {
    animateOnMount: props.animateOnMount,
    onExited: props.onExited,
  });
  if (!mounted || value === null) return null;
  return (
    <div
      className="tec-fold-shelf"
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
}): ReactElement {
  const [retrying, setRetrying] = useState(false);
  return (
    <button
      type="button"
      className={resolveChipClass(props.tone)}
      disabled={retrying}
      onClick={() => {
        if (retrying) return;
        setRetrying(true);
        void Promise.resolve(props.onRetryWake(props.target)).finally(() => {
          setRetrying(false);
        });
      }}
    >
      {retrying ? "Retrying…" : "Retry"}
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
