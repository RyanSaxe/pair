/**
 * Gliding priority floating status capsule rendered above the dock (or above
 * the Command Sheet for Undo toasts): displays live agent status, 1-click
 * unread thread jumps, split working/reply notices, revision reload banners,
 * and wake failure copy/retry actions.
 */
import type { CSSProperties, ReactElement } from "react";
import { useRef, useState } from "react";
import { X } from "lucide-react";
import type { DeliveryReceipt } from "@pair/protocol/overlay-types";
import { copyTextSafely } from "../clipboard.ts";
import type { StatusPillAction, StatusPillModel } from "../state/status.ts";
import type { WakeRetryRequest } from "../transport.ts";

function CopyPromptButton(props: { text: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  return (
    <button
      type="button"
      className="st-btn warn"
      onClick={() => {
        void copyTextSafely(props.text).then((ok) => {
          if (!ok) return;
          setCopied(true);
          if (copyTimerRef.current !== null) {
            window.clearTimeout(copyTimerRef.current);
          }
          copyTimerRef.current = window.setTimeout(() => {
            copyTimerRef.current = null;
            setCopied(false);
          }, 1800);
        });
      }}
    >
      {copied ? "Copied" : "Copy prompt"}
    </button>
  );
}

function RetryWakeButton(props: {
  target: WakeRetryRequest;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const [retrying, setRetrying] = useState(false);
  return (
    <button
      type="button"
      className="st-btn warn"
      disabled={retrying}
      onClick={() => {
        if (retrying) return;
        setRetrying(true);
        void Promise.resolve(props.onRetryWake(props.target))
          .catch(() => undefined)
          .finally(() => setRetrying(false));
      }}
    >
      {retrying ? "Retrying…" : "Retry"}
    </button>
  );
}

const ACTION_TONE_CLASS: Readonly<Record<string, string>> = {
  accent: "st-btn accent",
  ok: "st-btn ok",
};

function SecondaryActionButton(props: {
  pill: StatusPillModel;
  onStatusAction: (action: StatusPillAction) => void;
}): ReactElement | null {
  const { secondaryLabel, secondaryAction } = props.pill;
  if (!secondaryLabel || !secondaryAction) return null;
  return (
    <>
      <span className="st-div" aria-hidden="true" />
      <button
        type="button"
        className="st-btn accent"
        onClick={() => props.onStatusAction(secondaryAction)}
      >
        {secondaryLabel}
      </button>
    </>
  );
}

function PrimaryActionButton(props: {
  pill: StatusPillModel;
  onStatusAction: (action: StatusPillAction) => void;
}): ReactElement | null {
  const { actionLabel, action, actionTone } = props.pill;
  if (!actionLabel || !action) return null;
  const cls = (actionTone && ACTION_TONE_CLASS[actionTone]) || "st-btn";
  return (
    <button
      type="button"
      className={cls}
      onClick={() => props.onStatusAction(action)}
    >
      {actionLabel}
    </button>
  );
}

function hasAnyPillAction(
  pill: StatusPillModel,
  dismissKey: string | undefined,
): boolean {
  return Boolean(
    pill.copyText ||
    pill.retryTarget ||
    (pill.actionLabel && pill.action) ||
    (pill.secondaryLabel && pill.secondaryAction) ||
    dismissKey,
  );
}

function StatusPillActions(props: {
  pill: StatusPillModel;
  onStatusAction: (action: StatusPillAction) => void;
  onDismissWake?: (key: string) => void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement | null {
  const { pill, onDismissWake } = props;
  const dismissKey = onDismissWake ? pill.dismissKey : undefined;
  if (!hasAnyPillAction(pill, dismissKey)) return null;
  return (
    <span className="st-actions">
      {pill.copyText && <CopyPromptButton text={pill.copyText} />}
      {pill.retryTarget && (
        <RetryWakeButton
          target={pill.retryTarget}
          onRetryWake={props.onRetryWake}
        />
      )}
      <PrimaryActionButton pill={pill} onStatusAction={props.onStatusAction} />
      <SecondaryActionButton
        pill={pill}
        onStatusAction={props.onStatusAction}
      />
      {dismissKey && (
        <button
          type="button"
          className="st-dismiss"
          aria-label="Dismiss notice"
          onClick={() => onDismissWake?.(dismissKey)}
        >
          <X size={12} />
        </button>
      )}
    </span>
  );
}

export function StatusPill(props: {
  pill: StatusPillModel;
  style?: CSSProperties;
  className?: string;
  onStatusAction: (action: StatusPillAction) => void;
  onDismissWake?: (key: string) => void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const { pill } = props;
  const bodyAction =
    pill.action && !pill.actionLabel && !pill.copyText && !pill.retryTarget
      ? pill.action
      : null;

  return (
    <output
      className={
        props.className
          ? `status-pill ink ${props.className}`
          : "status-pill ink"
      }
      data-tone={pill.tone}
      data-busy={pill.busy ? "true" : undefined}
      aria-live="polite"
      style={props.style}
    >
      {bodyAction ? (
        <button
          type="button"
          className="st-trigger"
          onClick={() => props.onStatusAction(bodyAction)}
        >
          <span className="st-dot" aria-hidden="true" />
          <span key={pill.text} className="st-text" title={pill.text}>
            {pill.text}
          </span>
        </button>
      ) : (
        <>
          <span className="st-dot" aria-hidden="true" />
          <span key={pill.text} className="st-text" title={pill.text}>
            {pill.text}
          </span>
        </>
      )}
      <StatusPillActions
        pill={pill}
        onStatusAction={props.onStatusAction}
        onDismissWake={props.onDismissWake}
        onRetryWake={props.onRetryWake}
      />
    </output>
  );
}
