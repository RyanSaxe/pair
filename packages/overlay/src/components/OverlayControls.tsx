/**
 * Shared accessible form controls (Switch and Checkbox) used across overlay
 * surfaces so toggles and checkboxes share consistent ARIA semantics, visual
 * affordances, and focus rings.
 */
import type { ReactElement } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyTextSafely } from "../clipboard.ts";
import { parseSnippetHighlights } from "../state/search.ts";

const DEFAULT_COPY_CONFIRM_MS = 1500;

export function useCopyFeedback(confirmMs = DEFAULT_COPY_CONFIRM_MS): {
  readonly copied: boolean;
  readonly copy: (text: string) => Promise<boolean>;
  readonly reset: () => void;
} {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  const reset = useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setCopied(false);
  }, []);
  const copy = useCallback(
    async (text: string): Promise<boolean> => {
      const ok = await copyTextSafely(text);
      if (!ok) {
        reset();
        return false;
      }
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setCopied(false);
      }, confirmMs);
      return true;
    },
    [confirmMs, reset],
  );
  return { copied, copy, reset };
}

export interface CopyActionButtonProps {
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
  readonly markClassName?: string;
}): ReactElement {
  const { text, query, markClassName } = props;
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
          <mark key={seg.key} className={markClassName}>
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

export interface OverlaySwitchProps {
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
      className={props.className ?? "settings-switch"}
      {...props.dataAttr}
      onClick={() => props.onChange(!props.checked)}
    >
      <span className="settings-switch-thumb" aria-hidden="true" />
    </button>
  );
}

export interface OverlayCheckboxProps {
  readonly label: string;
  readonly checked: boolean;
  readonly variant?: "composer" | "host-modal";
  readonly fieldId?: string;
  readonly onChange: (checked: boolean) => void;
}

export function OverlayCheckbox(props: OverlayCheckboxProps): ReactElement {
  if (props.variant === "host-modal") {
    return (
      <label className="hm-check">
        <input
          type="checkbox"
          checked={props.checked}
          data-hm-field={props.fieldId}
          onChange={(e) => props.onChange(e.currentTarget.checked)}
        />
        <span className="hm-check-box" aria-hidden="true">
          {props.checked && <Check size={11} strokeWidth={3} />}
        </span>
        <span>{props.label}</span>
      </label>
    );
  }
  return (
    <label className="check" data-checked={props.checked ? "true" : "false"}>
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
