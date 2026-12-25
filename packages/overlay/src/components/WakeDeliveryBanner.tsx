/** Tells the reviewer their message was saved but did not reach the agent. */
import { type ReactElement, useState } from "react";
import type { DeliveryReceipt } from "@ryansaxe/pair-protocol/overlay-types";
import type { WakeRetryRequest } from "../transport.ts";
import { CopyActionButton } from "./OverlayControls.tsx";

export type RetryWake = (
  req: WakeRetryRequest,
) => Promise<DeliveryReceipt | undefined> | void;

function WakeRetryButton(props: {
  readonly retryTarget: WakeRetryRequest;
  readonly onRetryWake: RetryWake;
}): ReactElement {
  const [retrying, setRetrying] = useState(false);
  return (
    <button
      type="button"
      className="inline-warn-btn"
      disabled={retrying}
      onClick={() => {
        if (retrying) return;
        setRetrying(true);
        void Promise.resolve(props.onRetryWake(props.retryTarget))
          .catch(() => undefined)
          .finally(() => setRetrying(false));
      }}
    >
      {retrying ? "Retrying…" : "Retry"}
    </button>
  );
}

function resolveWakeLabel(
  state: DeliveryReceipt["state"],
  saved: boolean,
): string {
  if (state === "wake_unavailable") {
    return saved ? "Saved · Agent not connected" : "Agent not connected";
  }
  return saved ? "Saved · Couldn't reach agent" : "Couldn't reach agent";
}

function WakeBannerActions(props: {
  readonly fallbackPrompt?: string;
  readonly retryTarget: WakeRetryRequest;
  readonly actionsClassName: string;
  readonly onRetryWake?: RetryWake;
}): ReactElement | null {
  if (!props.fallbackPrompt && !props.onRetryWake) return null;
  return (
    <span className={props.actionsClassName}>
      {props.fallbackPrompt && (
        <CopyActionButton
          text={props.fallbackPrompt}
          label="Copy prompt"
          className="inline-warn-btn"
          iconSize={11}
        />
      )}
      {props.onRetryWake && (
        <WakeRetryButton
          retryTarget={props.retryTarget}
          onRetryWake={props.onRetryWake}
        />
      )}
    </span>
  );
}

export function WakeDeliveryBanner(props: {
  readonly receipt: DeliveryReceipt;
  readonly retryTarget: WakeRetryRequest;
  readonly onRetryWake?: RetryWake;
  readonly className?: string;
  readonly textClassName?: string;
  readonly actionsClassName?: string;
  readonly savedPrefix?: boolean;
}): ReactElement | null {
  const { receipt } = props;
  if (receipt.state !== "wake_failed" && receipt.state !== "wake_unavailable") {
    return null;
  }
  return (
    <div
      className={props.className ?? "msg-delivery-warn ov-row ov-fg-2 ov-gap-5"}
    >
      <span className="status-dot is-warn" aria-hidden="true" />
      <span className={props.textClassName ?? "ov-nowrap ov-fg"}>
        {resolveWakeLabel(receipt.state, props.savedPrefix ?? true)}
      </span>
      <WakeBannerActions
        fallbackPrompt={receipt.fallbackPrompt}
        retryTarget={props.retryTarget}
        actionsClassName={
          props.actionsClassName ??
          "msg-delivery-actions ov-inline ov-fixed ov-nowrap ov-gap-4"
        }
        onRetryWake={props.onRetryWake}
      />
    </div>
  );
}
