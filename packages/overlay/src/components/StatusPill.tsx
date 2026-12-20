/**
 * Unified floating status capsule anchored to the dock (or top corner on side
 * rails): renders live agent status, direct Undo interruptions with draining
 * progress bar, inline ✓ Copied confirmation (with HTTP-safe fallback),
 * hover-reveal × dismiss on persistent states, and a tight 8px +N multi-state
 * stacked card with per-state actions and Show less.
 */
import type { CSSProperties, ReactElement } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Copy, X } from "lucide-react";
import type { DeliveryReceipt } from "@ryansaxe/pair-protocol/overlay-types";
import { copyTextSafely } from "../clipboard.ts";
import {
  extractThreadIdFromRunId,
  type CalmRunSummary,
} from "../state/calmStatus.ts";
import type { StatusPillAction, StatusPillModel } from "../state/status.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { StatusDrawer } from "./StatusDrawer.tsx";

const INLINE_COPY_CONFIRM_MS = 1500;

function CopyActionButton(props: {
  text: string;
  label: string;
  tone: StatusPillModel["tone"];
  showIcon?: boolean;
  onCopyFallback?: (text: string) => void;
}): ReactElement {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return (): void => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const cls = props.tone === "warn" ? "st-btn warn" : "st-btn";
  return (
    <button
      type="button"
      className={cls}
      data-copied={copied ? "true" : undefined}
      onClick={() => {
        void copyTextSafely(props.text).then((ok) => {
          if (!ok) {
            setCopied(false);
            props.onCopyFallback?.(props.text);
            return;
          }
          setCopied(true);
          if (copyTimerRef.current !== null) {
            window.clearTimeout(copyTimerRef.current);
          }
          copyTimerRef.current = window.setTimeout(() => {
            copyTimerRef.current = null;
            setCopied(false);
          }, INLINE_COPY_CONFIRM_MS);
        });
      }}
    >
      {copied ? (
        <Check size={11} aria-hidden="true" />
      ) : (
        props.showIcon && <Copy size={11} aria-hidden="true" />
      )}
      <span>{copied ? "Copied" : props.label}</span>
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
  opts: { dismissKey: string | undefined; extraCount: number },
): boolean {
  return Boolean(
    pill.copyText ||
    pill.retryTarget ||
    (pill.actionLabel && pill.action) ||
    (pill.secondaryLabel && pill.secondaryAction) ||
    opts.extraCount > 0 ||
    opts.dismissKey,
  );
}

function DismissPillButton(props: {
  dismissKey: string | undefined;
  persistent?: boolean;
  onDismiss?: (key: string) => void;
}): ReactElement | null {
  const { dismissKey, onDismiss } = props;
  if (!dismissKey || !onDismiss) return null;
  const cls = props.persistent ? "st-dismiss st-dismiss-hover" : "st-dismiss";
  return (
    <button
      type="button"
      className={cls}
      aria-label="Dismiss notice"
      onClick={() => onDismiss(dismissKey)}
    >
      <X size={12} />
    </button>
  );
}

function StatusPillActions(props: {
  pill: StatusPillModel;
  extraCount?: number;
  onExpandStack?: () => void;
  onStatusAction: (action: StatusPillAction) => void;
  onDismissWake?: (key: string) => void;
  onCopyFallback?: (text: string) => void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement | null {
  const { pill, onDismissWake } = props;
  const extraCount = props.extraCount ?? 0;
  const dismissKey = onDismissWake ? pill.dismissKey : undefined;
  if (!hasAnyPillAction(pill, { dismissKey, extraCount })) return null;
  return (
    <span className="st-actions">
      {pill.copyText && (
        <CopyActionButton
          text={pill.copyText}
          label={pill.copyLabel ?? "Copy prompt"}
          tone={pill.tone}
          showIcon={pill.copyFallback}
          onCopyFallback={pill.copyFallback ? props.onCopyFallback : undefined}
        />
      )}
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
      {extraCount > 0 && props.onExpandStack && (
        <button
          type="button"
          className="st-more"
          aria-expanded={false}
          aria-label={`Show ${extraCount} more notices`}
          onClick={props.onExpandStack}
        >
          +{extraCount}
        </button>
      )}
      <DismissPillButton
        dismissKey={dismissKey}
        persistent={pill.persistent}
        onDismiss={onDismissWake}
      />
    </span>
  );
}

function StatusPillText(props: { pill: StatusPillModel }): ReactElement {
  const { pill } = props;
  if (pill.calmLabel && pill.elapsedText) {
    const elapsedCls = pill.elapsedIsHourScale
      ? "st-elapsed st-elapsed-hr"
      : "st-elapsed st-elapsed-min";
    return (
      <span className="st-text st-calm" title={pill.text}>
        <span className="st-text-full">
          <span className="st-calm-label">{pill.calmLabel}</span>
          <span className="st-calm-sep" aria-hidden="true">
            {" · "}
          </span>
          <span className={elapsedCls}>{pill.elapsedText}</span>
        </span>
        <span className="st-text-short">
          {pill.shortText ?? pill.calmLabel}
        </span>
      </span>
    );
  }
  if (pill.shortText) {
    return (
      <span className="st-text" title={pill.text}>
        <span className="st-text-full">{pill.text}</span>
        <span className="st-text-short">{pill.shortText}</span>
      </span>
    );
  }
  return (
    <span className="st-text" title={pill.text}>
      {pill.text}
    </span>
  );
}

function StatusPillBody(props: {
  pill: StatusPillModel;
  drawerOpen?: boolean;
  onToggleDrawer?: () => void;
  onStatusAction: (action: StatusPillAction) => void;
}): ReactElement {
  const { pill } = props;
  if (pill.drawerEnabled && props.onToggleDrawer) {
    return (
      <button
        type="button"
        className="st-trigger"
        aria-haspopup="dialog"
        aria-expanded={props.drawerOpen === true}
        onClick={props.onToggleDrawer}
      >
        <span className="st-dot" aria-hidden="true" />
        <StatusPillText pill={pill} />
        <span className="st-chev" aria-hidden="true">
          <ChevronDown size={13} />
        </span>
      </button>
    );
  }
  const bodyAction =
    pill.action && !pill.actionLabel && !pill.copyText && !pill.retryTarget
      ? pill.action
      : null;
  if (bodyAction) {
    return (
      <button
        type="button"
        className="st-trigger"
        onClick={() => props.onStatusAction(bodyAction)}
      >
        <span className="st-dot" aria-hidden="true" />
        <StatusPillText pill={pill} />
      </button>
    );
  }
  return (
    <>
      <span className="st-dot" aria-hidden="true" />
      <StatusPillText pill={pill} />
    </>
  );
}

function CopyFallbackDialog(props: {
  text: string;
  onClose: () => void;
}): ReactElement {
  const fallbackRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    fallbackRef.current?.focus();
    fallbackRef.current?.select();
  }, []);

  return (
    <dialog
      open
      className="copy-fallback-box ink"
      aria-label="Copy message for agent"
    >
      <div className="copy-fallback-hd">
        <span>Clipboard blocked · press ⌘C / Ctrl+C to copy</span>
        <button
          type="button"
          className="st-dismiss"
          aria-label="Close copy box"
          onClick={props.onClose}
        >
          <X size={12} />
        </button>
      </div>
      <textarea
        ref={fallbackRef}
        className="copy-fallback-area"
        readOnly
        rows={4}
        value={props.text}
        onFocus={(e) => e.currentTarget.select()}
      />
    </dialog>
  );
}

function StatusStackCard(props: {
  items: readonly StatusPillModel[];
  onCollapse: () => void;
  onStatusAction: (action: StatusPillAction) => void;
  onDismissWake?: (key: string) => void;
  onCopyFallback: (text: string) => void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  return (
    <section
      className="status-stack ink"
      aria-label="Active status notices"
      aria-live="polite"
    >
      <div className="st-stack-list">
        {props.items.map((item) => (
          <div
            key={item.dismissKey ?? item.text}
            className="st-stack-row"
            data-tone={item.tone}
            data-busy={item.busy ? "true" : undefined}
          >
            <StatusPillBody pill={item} onStatusAction={props.onStatusAction} />
            <StatusPillActions
              pill={item}
              onStatusAction={props.onStatusAction}
              onDismissWake={props.onDismissWake}
              onCopyFallback={props.onCopyFallback}
              onRetryWake={props.onRetryWake}
            />
          </div>
        ))}
      </div>
      <div className="st-stack-ft">
        <span className="st-stack-count">{props.items.length} notices</span>
        <button
          type="button"
          className="st-less-btn"
          onClick={props.onCollapse}
        >
          Show less
        </button>
      </div>
    </section>
  );
}

function drainResetKey(pill: StatusPillModel): string {
  if (pill.action?.kind === "undo_delete") {
    return `${pill.action.noteId}:${pill.text}`;
  }
  return pill.text;
}

function SingleStatusPill(props: {
  pill: StatusPillModel;
  extraCount: number;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  onExpandStack: () => void;
  onStatusAction: (action: StatusPillAction) => void;
  onDismissWake?: (key: string) => void;
  onCopyFallback: (text: string) => void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const { pill } = props;
  const drainMs = pill.drainDurationMs;
  return (
    <output
      className="status-pill ink"
      data-tone={pill.tone}
      data-busy={pill.busy ? "true" : undefined}
      data-drain={drainMs ? "true" : undefined}
      aria-live="polite"
    >
      <StatusPillBody
        pill={pill}
        drawerOpen={props.drawerOpen}
        onToggleDrawer={props.onToggleDrawer}
        onStatusAction={props.onStatusAction}
      />
      <StatusPillActions
        pill={pill}
        extraCount={props.extraCount}
        onExpandStack={props.onExpandStack}
        onStatusAction={props.onStatusAction}
        onDismissWake={props.onDismissWake}
        onCopyFallback={props.onCopyFallback}
        onRetryWake={props.onRetryWake}
      />
      {drainMs && (
        <span
          key={drainResetKey(pill)}
          className="st-drain"
          style={{ animationDuration: `${drainMs}ms` }}
          aria-hidden="true"
        />
      )}
    </output>
  );
}

function useDrawerDismiss(
  open: boolean,
  slotRef: { current: HTMLDivElement | null },
  onClose: () => void,
): void {
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    const onPointerDown = (event: PointerEvent): void => {
      const slot = slotRef.current;
      if (slot && !event.composedPath().includes(slot)) {
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return (): void => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, slotRef, onClose]);
}

function renderStatusDrawerIfOpen(opts: {
  showDrawer: boolean;
  pill: StatusPillModel;
  onCopyFallback: (text: string) => void;
  onOpenRun: (run: CalmRunSummary) => void;
}): ReactElement | null {
  if (!opts.showDrawer) return null;
  return (
    <StatusDrawer
      runs={opts.pill.runs ?? []}
      offlineHandoff={opts.pill.drawerOfflineHandoff}
      handoffText={opts.pill.copyText}
      onCopyFallback={opts.onCopyFallback}
      onOpenRun={opts.onOpenRun}
    />
  );
}

function statusSlotClass(extraClass?: string): string {
  return extraClass ? `status-slot ${extraClass}` : "status-slot";
}

function statusDirection(openDirection?: "above" | "below"): "above" | "below" {
  return openDirection === "below" ? "below" : "above";
}

export function StatusPill(props: {
  pill: StatusPillModel;
  style?: CSSProperties;
  className?: string;
  align?: "start" | "center" | "end";
  openDirection?: "above" | "below";
  onStatusAction: (action: StatusPillAction) => void;
  onDismissWake?: (key: string) => void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const { pill } = props;
  const slotRef = useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [fallbackText, setFallbackText] = useState<string | null>(null);
  const extras = pill.extraStates ?? [];
  const showStack = expanded && extras.length > 0;
  const showDrawer = drawerOpen && !showStack && pill.drawerEnabled === true;
  const direction = statusDirection(props.openDirection);
  const closeDrawer = useCallback((): void => setDrawerOpen(false), []);
  const { onStatusAction } = props;
  const handleOpenRun = useCallback(
    (run: CalmRunSummary): void => {
      const threadId = run.threadId ?? extractThreadIdFromRunId(run.runId);
      if (threadId) {
        setDrawerOpen(false);
        onStatusAction({ kind: "open_thread", threadId });
        return;
      }
      if (run.href) {
        setDrawerOpen(false);
        onStatusAction({ kind: "navigate_href", href: run.href });
      }
    },
    [onStatusAction],
  );

  useDrawerDismiss(showDrawer, slotRef, closeDrawer);

  const drawerNode = renderStatusDrawerIfOpen({
    showDrawer,
    pill,
    onCopyFallback: setFallbackText,
    onOpenRun: handleOpenRun,
  });
  const slotClass = statusSlotClass(props.className);
  const pillOrStack = showStack ? (
    <StatusStackCard
      items={[pill, ...extras]}
      onCollapse={() => setExpanded(false)}
      onStatusAction={props.onStatusAction}
      onDismissWake={(key) => {
        if (extras.length <= 1) setExpanded(false);
        props.onDismissWake?.(key);
      }}
      onCopyFallback={setFallbackText}
      onRetryWake={props.onRetryWake}
    />
  ) : (
    <SingleStatusPill
      pill={pill}
      extraCount={extras.length}
      drawerOpen={showDrawer}
      onToggleDrawer={() => setDrawerOpen((prev) => !prev)}
      onExpandStack={() => {
        setDrawerOpen(false);
        setExpanded(true);
      }}
      onStatusAction={props.onStatusAction}
      onDismissWake={props.onDismissWake}
      onCopyFallback={setFallbackText}
      onRetryWake={props.onRetryWake}
    />
  );

  return (
    <div
      ref={slotRef}
      className={slotClass}
      data-align={props.align ?? "end"}
      data-direction={direction}
      style={props.style}
    >
      {fallbackText !== null && (
        <CopyFallbackDialog
          text={fallbackText}
          onClose={() => setFallbackText(null)}
        />
      )}
      {direction === "above" ? (
        <>
          {drawerNode}
          {pillOrStack}
        </>
      ) : (
        <>
          {pillOrStack}
          {drawerNode}
        </>
      )}
    </div>
  );
}
