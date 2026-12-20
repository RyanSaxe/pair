/**
 * Structured review blocks for @/ui: Decision, Checklist (both auto-bound to
 * window.__artifact inputs via useFeedbackState and registered via
 * useInputMeta), Sources, and Steps.
 */
import type { CSSProperties, ReactElement } from "react";
import { useMemo } from "react";
import type { InputDescriptor } from "@ryansaxe/pair-protocol/overlay-types";
import {
  isReadOnlyDocument,
  scopeInputKey,
  useFeedbackState,
  useInputMeta,
} from "../hooks/useArtifactBridge.ts";
import { cx } from "./classNames.ts";

export interface DecisionOption {
  value?: string;
  id?: string;
  label: string;
  description?: string;
}

function resolveDecisionOptionValue(opt: DecisionOption): string {
  if (typeof opt.value === "string" && opt.value.length > 0) return opt.value;
  if (typeof opt.id === "string" && opt.id.length > 0) return opt.id;
  return "";
}

export interface DecisionProps {
  id: string;
  label: string;
  options: DecisionOption[];
  defaultValue?: string;
  className?: string;
  style?: CSSProperties;
}

function hydrateString(raw: unknown): string | undefined {
  return typeof raw === "string" ? raw : undefined;
}

function hydrateStringList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((item): item is string => typeof item === "string");
}

function formatDecisionValueLabel(
  value: string,
  options: readonly DecisionOption[],
): string {
  return (
    options.find((opt) => resolveDecisionOptionValue(opt) === value)?.label ??
    value
  );
}

function formatChecklistValueLabel(
  values: readonly string[],
  items: readonly ChecklistItem[],
): string {
  return values
    .map((id) => items.find((item) => item.id === id)?.label ?? id)
    .join(", ");
}

export function Decision(props: DecisionProps): ReactElement {
  const readOnly = isReadOnlyDocument();
  const scopedKey = scopeInputKey(props.id);
  const meta = useMemo<InputDescriptor>(
    () => ({
      label: props.label,
      options: Object.fromEntries(
        props.options
          .map((opt) => [resolveDecisionOptionValue(opt), opt.label] as const)
          .filter(([val]) => val.length > 0),
      ),
    }),
    [props.label, props.options],
  );
  useInputMeta(props.id, meta);

  const [selected, setSelected] = useFeedbackState<string>(
    props.id,
    props.defaultValue ?? "",
    {
      hydrate: hydrateString,
      label: props.label,
      kind: "decision",
      formatValueLabel: (val) => formatDecisionValueLabel(val, props.options),
    },
  );

  return (
    <fieldset
      className={cx("pk-decision", props.className)}
      data-decision-id={props.id}
      data-readonly={readOnly ? "true" : undefined}
      disabled={readOnly}
      style={props.style}
    >
      <legend className="pk-decision-legend">{props.label}</legend>
      <div className="pk-decision-list">
        {props.options.map((opt, index) => {
          const optValue = resolveDecisionOptionValue(opt);
          const isSelected = optValue.length > 0 && selected === optValue;
          return (
            <label
              key={optValue || `opt-${index}`}
              className="pk-decision-opt"
              data-selected={isSelected}
            >
              <input
                type="radio"
                name={`pk-decision-${scopedKey}`}
                value={optValue}
                checked={isSelected}
                disabled={readOnly || optValue.length === 0}
                onClick={() => {
                  if (readOnly || !isSelected) return;
                  setSelected("");
                }}
                onChange={() => {
                  if (readOnly || optValue.length === 0) return;
                  setSelected(optValue);
                }}
              />
              <span>
                <div className="pk-decision-title">{opt.label}</div>
                {opt.description && (
                  <div className="pk-decision-desc">{opt.description}</div>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export interface ChecklistItem {
  id: string;
  label: string;
  detail?: string;
}

export interface ChecklistProps {
  id: string;
  label: string;
  items: ChecklistItem[];
  defaultChecked?: string[];
  className?: string;
  style?: CSSProperties;
}

export function Checklist(props: ChecklistProps): ReactElement {
  const readOnly = isReadOnlyDocument();
  const meta = useMemo<InputDescriptor>(
    () => ({
      label: props.label,
      options: Object.fromEntries(
        props.items.map((item) => [item.id, item.label]),
      ),
      emptyText: "None selected",
    }),
    [props.label, props.items],
  );
  useInputMeta(props.id, meta);

  const [checked, setChecked] = useFeedbackState<string[]>(
    props.id,
    props.defaultChecked ?? [],
    {
      hydrate: hydrateStringList,
      label: props.label,
      kind: "checklist",
      formatValueLabel: (vals) => formatChecklistValueLabel(vals, props.items),
    },
  );

  const toggle = (itemId: string): void => {
    if (readOnly) return;
    const next = checked.includes(itemId)
      ? checked.filter((id) => id !== itemId)
      : [...checked, itemId];
    setChecked(next);
  };

  return (
    <fieldset
      className={cx("pk-decision", props.className)}
      data-checklist-id={props.id}
      data-readonly={readOnly ? "true" : undefined}
      disabled={readOnly}
      style={props.style}
    >
      <legend className="pk-decision-legend">{props.label}</legend>
      <div className="pk-check-list">
        {props.items.map((item) => {
          const isChecked = checked.includes(item.id);
          return (
            <label
              key={item.id}
              className="pk-check-item"
              data-checked={isChecked}
            >
              <input
                type="checkbox"
                value={item.id}
                checked={isChecked}
                disabled={readOnly}
                onChange={() => toggle(item.id)}
              />
              <span>
                <span className="pk-check-label">{item.label}</span>
                {item.detail && (
                  <div className="pk-decision-desc">{item.detail}</div>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export interface SourceItem {
  title: string;
  path?: string;
  excerpt?: string;
}

export interface SourcesProps {
  title?: string;
  items: SourceItem[];
  defaultOpen?: boolean;
  className?: string;
  style?: CSSProperties;
}

export function Sources(props: SourcesProps): ReactElement {
  return (
    <details
      className={cx("pk-fold", props.className)}
      open={props.defaultOpen ?? false}
      style={props.style}
    >
      <summary className="pk-fold-summary">
        <span>{props.title ?? "Sources"}</span>
        <span className="pk-badge">{props.items.length}</span>
      </summary>
      <div className="pk-fold-body">
        {props.items.map((item) => (
          <div
            key={`${item.title}:${item.path ?? ""}`}
            className="pk-source-row"
          >
            <div className="pk-source-title">{item.title}</div>
            {item.path && <div className="pk-source-path">{item.path}</div>}
            {item.excerpt && (
              <p className="pk-source-excerpt">{item.excerpt}</p>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}

export interface StepItem {
  label: string;
  detail?: string;
  status?: "pending" | "active" | "done";
}

export interface StepsProps {
  title?: string;
  items: StepItem[];
  defaultOpen?: boolean;
  className?: string;
  style?: CSSProperties;
}

export function Steps(props: StepsProps): ReactElement {
  const doneCount = props.items.filter((item) => item.status === "done").length;
  return (
    <details
      className={cx("pk-fold", props.className)}
      open={props.defaultOpen ?? true}
      style={props.style}
    >
      <summary className="pk-fold-summary">
        <span>{props.title ?? "Steps"}</span>
        <span className="pk-badge">
          {doneCount}/{props.items.length}
        </span>
      </summary>
      <div className="pk-fold-body">
        {props.items.map((item) => (
          <div
            key={`${item.label}:${item.detail ?? ""}`}
            className="pk-step-row"
          >
            <span
              className="pk-step-dot"
              data-status={item.status ?? "pending"}
            />
            <div>
              <div>{item.label}</div>
              {item.detail && (
                <div className="pk-step-detail">{item.detail}</div>
              )}
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}
