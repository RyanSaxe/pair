/**
 * Shared tiny UI building blocks for @/ui: class merging, SVG icons,
 * clipboard copy button, and accessible form field frame.
 */
import type { ReactElement } from "react";
import { useCopyFeedback } from "../hooks/useCopyFeedback.ts";

export function cx(base: string, extra?: string | false | null): string {
  const trimmed = typeof extra === "string" ? extra.trim() : "";
  return trimmed.length > 0 ? `${base} ${trimmed}` : base;
}

type IconName =
  | "chevronDown"
  | "chevronLeft"
  | "chevronRight"
  | "close"
  | "check"
  | "plus"
  | "wrap"
  | "copy";

const PATHS: Record<
  Exclude<IconName, "copy">,
  readonly [d: string, size?: number, sw?: number, vb?: string]
> = {
  chevronDown: ["M4 6l4 4 4-4"],
  chevronLeft: ["M10 3.5L5.5 8L10 12.5"],
  chevronRight: ["M6 3.5L10.5 8L6 12.5"],
  close: ["M4 4l8 8M12 4l-8 8"],
  check: ["M3.5 8.5L6.5 11.5L12.5 4.5", 13, 2],
  plus: ["M6 2.5v7M2.5 6h7", 11, 1.6, "0 0 12 12"],
  wrap: ["M2 4h12M2 8h8.5a2.5 2.5 0 0 1 0 5H8m0 0 2-2m-2 2 2 2M2 12h3"],
};

const SVG_BASE = {
  fill: "none",
  stroke: "currentColor",
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

export function Icon(props: {
  name: IconName;
  className?: string;
}): ReactElement {
  if (props.name === "copy") {
    return (
      <svg
        {...SVG_BASE}
        className={props.className}
        viewBox="0 0 16 16"
        strokeWidth="1.6"
      >
        <rect width="8.5" height="8.5" x="5.5" y="5.5" rx="1.5" />
        <path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" />
      </svg>
    );
  }
  const [d, size = 14, sw = 1.75, vb = "0 0 16 16"] = PATHS[props.name];
  return (
    <svg
      {...SVG_BASE}
      className={props.className}
      width={size}
      height={size}
      viewBox={vb}
      strokeWidth={sw}
    >
      <path d={d} />
    </svg>
  );
}

export function CopyButton(props: {
  text: string;
  variant: "code" | "formula";
  resetMs?: number;
}): ReactElement {
  const { copied, copy } = useCopyFeedback(props.resetMs ?? 1500);
  if (props.variant === "formula") {
    return (
      <button
        type="button"
        className="pk-formula-copy"
        data-copied={copied}
        data-pair-ignore="true"
        onClick={() => copy(props.text)}
      >
        <Icon name="copy" />
        <span>{copied ? "Copied" : "Copy TeX"}</span>
      </button>
    );
  }
  return (
    <button
      type="button"
      className="pk-code-action pk-code-copy"
      data-copied={copied}
      onClick={() => copy(props.text)}
    >
      <span className="pk-code-copy-icon" aria-hidden="true">
        <Icon name="copy" className="pk-code-icon-copy" />
        <Icon name="check" className="pk-code-icon-check" />
      </span>
      <span className="pk-code-copy-label" data-reserve="Copied">
        {copied ? "Copied" : "Copy"}
      </span>
    </button>
  );
}

export function FieldFrame(props: {
  fieldId: string;
  label?: string;
  hint?: string;
  error?: string;
  wrapperClassName?: string;
  children: ReactElement;
}): ReactElement {
  if (!props.label && !props.error && !props.hint) return props.children;
  return (
    <div className={cx("pk-field", props.wrapperClassName)}>
      {props.label && (
        <label className="pk-field-label" htmlFor={props.fieldId}>
          {props.label}
        </label>
      )}
      {props.children}
      {props.hint && (
        <p id={`${props.fieldId}-hint`} className="pk-field-hint">
          {props.hint}
        </p>
      )}
      {props.error && (
        <p
          id={`${props.fieldId}-error`}
          className="pk-field-error"
          role="alert"
        >
          {props.error}
        </p>
      )}
    </div>
  );
}
