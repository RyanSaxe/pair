/**
 * Shared accessible controls: switch, checkbox, icon and copy buttons, animated
 * fold, inline error, highlighted text, and tablist keyboard navigation.
 */
import type { ReactElement, ReactNode, RefObject } from "react";
import { Check, Copy } from "lucide-react";
import { useCopyFeedback } from "../hooks/useSurfaceLifecycle.ts";
import { parseSnippetHighlights } from "../workbench/domHighlight.ts";

export { useCopyFeedback };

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
  readonly query: string;
}): ReactElement {
  const { text, query } = props;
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

/** Animated disclosure: `className` is the grid track, `-inner` its content. */
export function Fold(props: {
  readonly className: string;
  readonly innerClassName: string;
  readonly open: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div
      className={props.className}
      data-open={props.open ? "true" : "false"}
      aria-hidden={!props.open || undefined}
      inert={!props.open || undefined}
    >
      <div className={props.innerClassName}>{props.children}</div>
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
