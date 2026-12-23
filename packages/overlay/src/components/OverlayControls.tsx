/**
 * Shared accessible form controls (Switch and Checkbox) used across overlay
 * surfaces so toggles and checkboxes share consistent ARIA semantics, visual
 * affordances, and focus rings.
 */
import type { ReactElement } from "react";
import { Check } from "lucide-react";
import { parseSnippetHighlights } from "../state/search.ts";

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
