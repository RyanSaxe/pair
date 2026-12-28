import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  Fragment,
  useCallback,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Check, ChevronDown, Copy } from "lucide-react";
import {
  MOTION_FOLD_EXIT_MS,
  MOTION_MENU_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import {
  useDropdownKeyboardFocus,
  useMenuDismiss,
  useSingleTimer,
} from "../hooks/useDomPrimitives.ts";
import { copyTextSafely } from "../lib/dom.ts";
import { useLiveClock } from "../state/liveClock.ts";
import { canShowWakeRetry, useRunAction } from "../state/runStatus.ts";
import { isCoarsePointer } from "../viewport.ts";
import { parseSnippetHighlights } from "../workbench/workbenchSnippets.ts";
import type { DeliveryReceipt } from "@ryansaxe/pair-protocol/overlay-types";
import type { WakeRetryRequest } from "../transport.ts";

export function useCopyFeedback(confirmMs = 1500): {
  readonly copied: boolean;
  readonly copy: (text: string) => Promise<boolean>;
  readonly reset: () => void;
} {
  const [copied, setCopied] = useState(false);
  const timer = useSingleTimer();
  const reset = useCallback((): void => {
    timer.clear();
    setCopied(false);
  }, [timer]);
  const copy = useCallback(
    async (text: string): Promise<boolean> => {
      const ok = await copyTextSafely(text);
      if (!ok) {
        reset();
        return false;
      }
      setCopied(true);
      timer.start(() => setCopied(false), confirmMs);
      return true;
    },
    [confirmMs, reset, timer],
  );
  return { copied, copy, reset };
}

export interface DropdownMenuOption {
  readonly key: string;
  readonly label: string;
  readonly selected: boolean;
  readonly role?: "menuitemradio" | "menuitemcheckbox";
  readonly count?: number;
  readonly separatorBefore?: boolean;
  readonly onSelect: () => void;
}

export interface DropdownMenuProps {
  readonly label: string;
  readonly isSet: boolean;
  readonly open: boolean;
  readonly menuAriaLabel: string;
  readonly triggerDataAttrs?: Readonly<Record<string, string | undefined>>;
  readonly preventMouseSteal?: boolean;
  readonly items: readonly DropdownMenuOption[];
  readonly onToggle: () => void;
  readonly onDismiss: (viaKeyboard: boolean) => void;
}

function focusMenuItem(
  menu: HTMLElement | null,
  target: "selected" | "first" | "last",
): void {
  if (!menu) return;
  const items = Array.from(
    menu.querySelectorAll<HTMLButtonElement>("button.cw-fm-row"),
  );
  if (items.length === 0) return;
  if (target === "last") {
    items.at(-1)?.focus();
    return;
  }
  if (target === "selected") {
    const selected = items.find((btn) => btn.hasAttribute("data-selected"));
    (selected ?? items[0])?.focus();
    return;
  }
  items[0]?.focus();
}

function stepMenuFocus(menu: HTMLElement, delta: -1 | 1): void {
  const items = Array.from(
    menu.querySelectorAll<HTMLButtonElement>("button.cw-fm-row"),
  );
  if (items.length === 0) return;
  const root = menu.getRootNode();
  const active =
    root instanceof ShadowRoot ? root.activeElement : document.activeElement;
  const cur = active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
  let next: number;
  if (cur < 0) {
    next = delta > 0 ? 0 : items.length - 1;
  } else {
    next = (cur + delta + items.length) % items.length;
  }
  items[next]?.focus();
}

function handleMenuKeyDown(
  ev: ReactKeyboardEvent<HTMLDivElement>,
  onDismiss: (viaKeyboard: boolean) => void,
): void {
  if (ev.key === "Escape") {
    ev.preventDefault();
    ev.stopPropagation();
    onDismiss(true);
    return;
  }
  if (ev.key === "Home" || ev.key === "End") {
    ev.preventDefault();
    ev.stopPropagation();
    focusMenuItem(ev.currentTarget, ev.key === "Home" ? "first" : "last");
    return;
  }
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault();
    ev.stopPropagation();
    stepMenuFocus(ev.currentTarget, ev.key === "ArrowDown" ? 1 : -1);
  }
}

function preventStealOnDesktop(ev: { preventDefault: () => void }): void {
  if (!isCoarsePointer()) ev.preventDefault();
}

export function DropdownMenu(props: DropdownMenuProps): ReactElement {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const keyboardOpenRef = useRef<"selected" | "last" | null>(null);

  useMenuDismiss(props.open, anchorRef, props.onDismiss);
  useDropdownKeyboardFocus(props.open, menuRef, keyboardOpenRef);

  const presence = useFoldPresence(
    props.open ? props.items : null,
    MOTION_MENU_EXIT_MS,
    { animateOnMount: true },
  );

  const onMouseDown = props.preventMouseSteal
    ? preventStealOnDesktop
    : undefined;

  return (
    <div ref={anchorRef} className="cw-fanchor ov-min0">
      <button
        type="button"
        className={`cw-fbtn ov-inline ov-min0 ov-nowrap ov-fg-2 ov-gap-5${props.isSet ? " is-set" : ""}`}
        aria-expanded={props.open}
        aria-haspopup="menu"
        onMouseDown={onMouseDown}
        onKeyDown={(ev) => {
          if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
          ev.preventDefault();
          ev.stopPropagation();
          const target = ev.key === "ArrowUp" ? "last" : "selected";
          if (props.open) {
            focusMenuItem(menuRef.current, target);
          } else {
            keyboardOpenRef.current = target;
            props.onToggle();
          }
        }}
        onClick={props.onToggle}
        {...props.triggerDataAttrs}
      >
        <span>{props.label}</span>
        <ChevronDown
          size={12}
          className="cw-fchev ov-fixed"
          aria-hidden="true"
        />
      </button>
      {presence.mounted && presence.value && (
        <div
          ref={menuRef}
          className="cw-fmenu"
          role="menu"
          tabIndex={-1}
          aria-label={props.menuAriaLabel}
          data-open={presence.open ? "true" : "false"}
          aria-hidden={!props.open || undefined}
          inert={!props.open || undefined}
          onKeyDown={(ev) => handleMenuKeyDown(ev, props.onDismiss)}
        >
          {presence.value.map((opt) => (
            <Fragment key={opt.key}>
              {opt.separatorBefore && <div className="cw-fm-sep" />}
              <button
                type="button"
                role={opt.role ?? "menuitemradio"}
                aria-checked={opt.selected}
                className="cw-fm-row ov-split ov-block ov-fg"
                data-selected={opt.selected ? "" : undefined}
                onMouseDown={onMouseDown}
                onClick={opt.onSelect}
              >
                <span className="cw-fm-lbl ov-inline ov-min0 ov-gap-6">
                  <Check
                    size={12}
                    className="cw-fm-chk ov-fixed"
                    aria-hidden="true"
                  />
                  <span>{opt.label}</span>
                </span>
                {opt.count !== undefined && <b>{opt.count}</b>}
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

interface CopyActionButtonProps {
  readonly text: string;
  readonly label: string;
  readonly copiedLabel?: string;
  readonly className: string;
  readonly iconSize?: number;
  readonly showIdleIcon?: boolean;
  readonly onFallback?: (text: string) => void;
}

export function CopyActionButton(props: CopyActionButtonProps): ReactElement {
  const { copied, copy } = useCopyFeedback();
  const iconSize = props.iconSize ?? 12;
  return (
    <button
      type="button"
      className={props.className}
      data-copied={copied ? "true" : undefined}
      onClick={() => {
        void copy(props.text).then((ok) => {
          if (!ok) props.onFallback?.(props.text);
        });
      }}
    >
      {copied && <Check size={iconSize} aria-hidden="true" />}
      {!copied && props.showIdleIcon && (
        <Copy size={iconSize} aria-hidden="true" />
      )}
      <span>{copied ? (props.copiedLabel ?? "Copied") : props.label}</span>
    </button>
  );
}

export function HighlightedText(props: {
  readonly text: string;
  readonly query?: string;
}): ReactElement {
  const { text, query = "" } = props;
  if (!query.trim()) return <>{text}</>;
  const segments = parseSnippetHighlights(text, query);
  const keyed: Array<{
    readonly key: string;
    readonly text: string;
    readonly match: boolean;
  }> = [];
  let offset = 0;
  for (const seg of segments) {
    keyed.push({
      key: `${offset}:${seg.match ? "m" : "t"}:${seg.text}`,
      text: seg.text,
      match: seg.match,
    });
    offset += seg.text.length;
  }
  return (
    <>
      {keyed.map((seg) =>
        seg.match ? (
          <mark key={seg.key} className="pair-hit">
            {seg.text}
          </mark>
        ) : (
          <span key={seg.key}>{seg.text}</span>
        ),
      )}
    </>
  );
}

export function resolveTablistNextIndex(
  key: string,
  currentIndex: number,
  count: number,
): number {
  if (count <= 0) return -1;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown" || key === "ArrowRight") {
    return (currentIndex + 1 + count) % count;
  }
  if (key === "ArrowUp" || key === "ArrowLeft") {
    return (currentIndex - 1 + count) % count;
  }
  return -1;
}

interface OverlaySwitchProps {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly dataAttr?: Readonly<Record<string, string>>;
  readonly onChange: (checked: boolean) => void;
}

export function OverlaySwitch(props: OverlaySwitchProps): ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-label={props.label}
      aria-checked={props.checked}
      disabled={props.disabled}
      className={props.className ?? "settings-switch ov-fixed"}
      {...props.dataAttr}
      onClick={() => props.onChange(!props.checked)}
    >
      <span className="settings-switch-thumb" aria-hidden="true" />
    </button>
  );
}

interface OverlayCheckboxProps {
  readonly label: string;
  readonly checked: boolean;
  readonly variant?: "composer" | "host-modal";
  readonly fieldId?: string;
  readonly onChange: (checked: boolean) => void;
}

export function OverlayCheckbox(props: OverlayCheckboxProps): ReactElement {
  if (props.variant === "host-modal") {
    return (
      <label className="hm-check ov-inline ov-fg ov-gap-8">
        <input
          type="checkbox"
          checked={props.checked}
          data-hm-field={props.fieldId}
          onChange={(e) => props.onChange(e.currentTarget.checked)}
        />
        <span className="hm-check-box ov-glyph" aria-hidden="true">
          {props.checked && <Check size={11} strokeWidth={3} />}
        </span>
        <span>{props.label}</span>
      </label>
    );
  }
  return (
    <label
      className="check ov-inline ov-fg-2"
      data-checked={props.checked ? "true" : "false"}
    >
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(e) => props.onChange(e.currentTarget.checked)}
        style={{ position: "absolute", opacity: 0, pointerEvents: "none" }}
      />
      <i>
        <Check size={10} strokeWidth={3} />
      </i>
      <span>{props.label}</span>
    </label>
  );
}

const hasRenderableChild = (node: ReactNode): boolean =>
  node !== null && node !== undefined && node !== false;

/** Animated disclosure that keeps its last content until its close transition ends. */
export function Fold(props: {
  readonly className: string;
  readonly innerClassName: string;
  readonly open: boolean;
  readonly exitMs?: number;
  readonly animateOnMount?: boolean;
  readonly children: ReactNode;
}): ReactElement | null {
  const activeValue =
    props.open && hasRenderableChild(props.children) ? props.children : null;
  const presence = useFoldPresence<ReactNode>(
    activeValue,
    props.exitMs ?? MOTION_FOLD_EXIT_MS,
    {
      animateOnMount: props.animateOnMount ?? false,
    },
  );
  if (!presence.mounted) return null;
  const closed = !props.open || undefined;
  return (
    <div
      className={props.className}
      data-open={presence.open ? "true" : "false"}
      aria-hidden={closed}
      inert={closed}
    >
      <div className={props.innerClassName}>{presence.value}</div>
    </div>
  );
}

export function IconButton(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly tip?: boolean;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className={props.className ?? "icon-btn"}
      data-tip={props.tip ? props.label : undefined}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.icon}
    </button>
  );
}

export function InlineError(props: {
  readonly message: string;
  readonly actionLabel: string;
  readonly actionDisabled?: boolean;
  readonly onAction: () => void;
  readonly elRef?: RefObject<HTMLDivElement | null>;
}): ReactElement {
  return (
    <div
      ref={props.elRef}
      className="inline-error ov-split ov-fg ov-gap-8"
      role="alert"
    >
      <span>{props.message}</span>
      <button
        type="button"
        className="inline-warn-btn"
        disabled={props.actionDisabled}
        onClick={props.onAction}
      >
        {props.actionLabel}
      </button>
    </div>
  );
}

export type RetryWake = (
  req: WakeRetryRequest,
) => Promise<DeliveryReceipt | undefined> | void;

function WakeRetryButton(props: {
  readonly retryTarget: WakeRetryRequest;
  readonly onRetryWake: RetryWake;
}): ReactElement {
  const action = useRunAction({
    kind: "retry",
    run: () => props.onRetryWake(props.retryTarget),
  });
  return (
    <button
      type="button"
      className="inline-warn-btn"
      disabled={action.busy}
      onClick={action.trigger}
    >
      {action.busy ? "Retrying…" : "Retry"}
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
  const clock = useLiveClock();
  const { receipt } = props;
  if (!canShowWakeRetry(clock)) return null;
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
