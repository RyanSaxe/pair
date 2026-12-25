/**
 * Zero-dependency form and feedback primitives for @/ui: Button, Input,
 * Textarea, Progress, and Separator.
 */
import type {
  ButtonHTMLAttributes,
  CSSProperties,
  InputHTMLAttributes,
  ReactElement,
  TextareaHTMLAttributes,
} from "react";
import { useId } from "react";
import { cx } from "./classNames.ts";

export type ButtonVariant =
  | "default"
  | "primary"
  | "secondary"
  | "outline"
  | "ghost"
  | "destructive";

export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button(props: ButtonProps): ReactElement {
  const {
    variant = "default",
    size = "md",
    type = "button",
    className,
    children,
    ...rest
  } = props;
  return (
    <button
      {...rest}
      type={type}
      className={cx("pk-btn", className)}
      data-variant={variant}
      data-size={size}
    >
      {children}
    </button>
  );
}

interface FieldMeta {
  fieldId: string;
  label?: string;
  error?: string;
  hint?: string;
  wrapperClassName?: string;
  errorId?: string;
  hintId?: string;
  describedBy?: string;
}

interface FieldWrapperProps {
  label?: string;
  error?: string;
  hint?: string;
  wrapperClassName?: string;
  id?: string;
  "aria-describedby"?: string;
}

function useFieldMeta(props: FieldWrapperProps): FieldMeta {
  const generatedId = useId();
  const fieldId = props.id ?? generatedId;
  const errorId = props.error ? `${fieldId}-error` : undefined;
  const hintId = props.hint ? `${fieldId}-hint` : undefined;
  const describedBy =
    [props["aria-describedby"], errorId, hintId].filter(Boolean).join(" ") ||
    undefined;
  return {
    fieldId,
    label: props.label,
    error: props.error,
    hint: props.hint,
    wrapperClassName: props.wrapperClassName,
    errorId,
    hintId,
    describedBy,
  };
}

function FieldFrame(props: {
  meta: FieldMeta;
  control: ReactElement;
}): ReactElement {
  const { meta, control } = props;
  if (!meta.label && !meta.error && !meta.hint) return control;
  return (
    <div className={cx("pk-field", meta.wrapperClassName)}>
      {meta.label && (
        <label className="pk-field-label" htmlFor={meta.fieldId}>
          {meta.label}
        </label>
      )}
      {control}
      {meta.hint && (
        <p id={meta.hintId} className="pk-field-hint">
          {meta.hint}
        </p>
      )}
      {meta.error && (
        <p id={meta.errorId} className="pk-field-error" role="alert">
          {meta.error}
        </p>
      )}
    </div>
  );
}

export interface InputProps
  extends InputHTMLAttributes<HTMLInputElement>, FieldWrapperProps {}

export function Input(props: InputProps): ReactElement {
  const {
    label,
    error,
    hint,
    wrapperClassName,
    id,
    className,
    "aria-describedby": ariaDescribedBy,
    "aria-invalid": ariaInvalid,
    ...rest
  } = props;
  const meta = useFieldMeta({
    id,
    label,
    error,
    hint,
    wrapperClassName,
    "aria-describedby": ariaDescribedBy,
  });

  return (
    <FieldFrame
      meta={meta}
      control={
        <input
          {...rest}
          id={meta.fieldId}
          className={cx("pk-input", className)}
          aria-invalid={ariaInvalid ?? (error ? true : undefined)}
          aria-describedby={meta.describedBy}
        />
      }
    />
  );
}

export interface TextareaProps
  extends TextareaHTMLAttributes<HTMLTextAreaElement>, FieldWrapperProps {}

export function Textarea(props: TextareaProps): ReactElement {
  const {
    label,
    error,
    hint,
    wrapperClassName,
    id,
    className,
    "aria-describedby": ariaDescribedBy,
    "aria-invalid": ariaInvalid,
    ...rest
  } = props;
  const meta = useFieldMeta({
    id,
    label,
    error,
    hint,
    wrapperClassName,
    "aria-describedby": ariaDescribedBy,
  });

  return (
    <FieldFrame
      meta={meta}
      control={
        <textarea
          {...rest}
          id={meta.fieldId}
          className={cx("pk-textarea", className)}
          aria-invalid={ariaInvalid ?? (error ? true : undefined)}
          aria-describedby={meta.describedBy}
        />
      }
    />
  );
}

export type ProgressTone = "accent" | "ok" | "warn" | "danger";

export interface ProgressProps {
  id?: string;
  value: number;
  max?: number;
  label?: string;
  showValue?: boolean;
  tone?: ProgressTone;
  className?: string;
  style?: CSSProperties;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-valuetext"?: string;
}

function computeProgressMetrics(props: ProgressProps): {
  readonly safeMax: number;
  readonly clamped: number;
  readonly pct: number;
  readonly showValue: boolean;
  readonly ariaLabel: string | undefined;
} {
  const safeMax = props.max && props.max > 0 ? props.max : 100;
  const rawValue = Number.isFinite(props.value) ? props.value : 0;
  const clamped = Math.min(safeMax, Math.max(0, rawValue));
  return {
    safeMax,
    clamped,
    pct: Math.round((clamped / safeMax) * 100),
    showValue: props.showValue ?? Boolean(props.label),
    ariaLabel:
      props["aria-label"] ??
      (props["aria-labelledby"] ? undefined : props.label),
  };
}

export function Progress(props: ProgressProps): ReactElement {
  const { safeMax, clamped, pct, showValue, ariaLabel } =
    computeProgressMetrics(props);

  return (
    <div
      id={props.id}
      className={cx("pk-progress", props.className)}
      data-tone={props.tone ?? "accent"}
      style={props.style}
    >
      {(props.label || showValue) && (
        <div className="pk-progress-head">
          {props.label && (
            <span className="pk-progress-label">{props.label}</span>
          )}
          {showValue && <span className="pk-progress-val">{pct}%</span>}
        </div>
      )}
      <progress
        className="pk-progress-bar"
        value={clamped}
        max={safeMax}
        aria-label={ariaLabel}
        aria-labelledby={props["aria-labelledby"]}
        aria-valuetext={props["aria-valuetext"]}
      />
    </div>
  );
}

export interface SeparatorProps {
  orientation?: "horizontal" | "vertical";
  decorative?: boolean;
  className?: string;
  style?: CSSProperties;
}

export function Separator(props: SeparatorProps): ReactElement {
  const orientation = props.orientation ?? "horizontal";
  const decorative = props.decorative ?? false;
  return (
    <div
      role={decorative ? "none" : "separator"}
      aria-orientation={decorative ? undefined : orientation}
      data-orientation={orientation}
      className={cx("pk-separator", props.className)}
      style={props.style}
    />
  );
}
