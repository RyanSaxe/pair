/**
 * Structured review blocks for @/ui: Decision, Checklist, Sources, and Steps.
 */
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { useId, useMemo, useState } from "react";
import type { InputDescriptor } from "@ryansaxe/pair-protocol/overlay-types";
import {
  isReadOnlyDocument,
  scopeInputKey,
  useFeedbackState,
  useInputMeta,
} from "../hooks/useArtifactBridge.ts";
import { cx, Icon } from "./shared.tsx";

export interface DecisionOption {
  value?: string;
  id?: string;
  label: string;
  description?: string;
}
export interface DecisionProps {
  id: string;
  label: string;
  options: DecisionOption[];
  defaultValue?: string;
  className?: string;
  style?: CSSProperties;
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

interface ReviewOpt {
  readonly value: string;
  readonly label: string;
  readonly detail?: string;
}

function ReviewOptions(props: {
  readonly id: string;
  readonly kind: "decision" | "checklist";
  readonly label: string;
  readonly options: readonly ReviewOpt[];
  readonly readOnly: boolean;
  readonly radioName?: string;
  readonly isSelected: (val: string) => boolean;
  readonly onSelect: (val: string, selected: boolean) => void;
  readonly className?: string;
  readonly style?: CSSProperties;
}): ReactElement {
  const isDecision = props.kind === "decision";
  const meta = useMemo<InputDescriptor>(
    () => ({
      label: props.label,
      options: Object.fromEntries(
        props.options.filter((o) => o.value).map((o) => [o.value, o.label]),
      ),
      ...(isDecision ? {} : { emptyText: "None selected" }),
    }),
    [isDecision, props.label, props.options],
  );
  useInputMeta(props.id, meta);

  const rowClass = isDecision ? "pk-decision-opt" : "pk-check-item";
  const inputType = isDecision ? "radio" : "checkbox";
  const titleClass = isDecision ? "pk-decision-title" : "pk-check-label";

  return (
    <fieldset
      className={cx("pk-decision", props.className)}
      data-decision-id={isDecision ? props.id : undefined}
      data-checklist-id={isDecision ? undefined : props.id}
      data-readonly={props.readOnly ? "true" : undefined}
      disabled={props.readOnly}
      style={props.style}
    >
      <legend className="pk-decision-legend">{props.label}</legend>
      <div className={isDecision ? "pk-decision-list" : "pk-check-list"}>
        {props.options.map((opt, idx) => {
          const active = opt.value.length > 0 && props.isSelected(opt.value);
          const stateAttr = isDecision
            ? { "data-selected": active }
            : { "data-checked": active };
          return (
            <label
              key={opt.value || `opt-${idx}`}
              className={rowClass}
              {...stateAttr}
            >
              <input
                type={inputType}
                name={props.radioName}
                value={opt.value}
                checked={active}
                disabled={props.readOnly || !opt.value}
                onClick={
                  isDecision && active
                    ? () => props.onSelect(opt.value, true)
                    : undefined
                }
                onChange={() => props.onSelect(opt.value, false)}
              />
              <span>
                <span
                  className={titleClass}
                  style={isDecision ? { display: "block" } : undefined}
                >
                  {opt.label}
                </span>
                {opt.detail && (
                  <div className="pk-decision-desc">{opt.detail}</div>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

const optVal = (o: DecisionOption): string =>
  (typeof o.value === "string" && o.value) ||
  (typeof o.id === "string" && o.id) ||
  "";

export function Decision(props: DecisionProps): ReactElement {
  const readOnly = isReadOnlyDocument();
  const options = useMemo<ReviewOpt[]>(
    () =>
      props.options.map((o) => ({
        value: optVal(o),
        label: o.label,
        detail: o.description,
      })),
    [props.options],
  );
  const [selected, setSelected] = useFeedbackState<string>(
    props.id,
    props.defaultValue ?? "",
    {
      hydrate: (raw) => (typeof raw === "string" ? raw : undefined),
      label: props.label,
      kind: "decision",
      formatValueLabel: (v) => options.find((o) => o.value === v)?.label ?? v,
    },
  );

  return (
    <ReviewOptions
      id={props.id}
      kind="decision"
      label={props.label}
      options={options}
      readOnly={readOnly}
      radioName={`pk-decision-${scopeInputKey(props.id)}`}
      isSelected={(v) => selected === v}
      onSelect={(v, deselect) => {
        if (!readOnly) setSelected(deselect ? "" : v);
      }}
      className={props.className}
      style={props.style}
    />
  );
}

export function Checklist(props: ChecklistProps): ReactElement {
  const readOnly = isReadOnlyDocument();
  const options = useMemo<ReviewOpt[]>(
    () =>
      props.items.map((i) => ({
        value: i.id,
        label: i.label,
        detail: i.detail,
      })),
    [props.items],
  );
  const [checked, setChecked] = useFeedbackState<string[]>(
    props.id,
    props.defaultChecked ?? [],
    {
      hydrate: (raw) =>
        Array.isArray(raw)
          ? raw.filter((v): v is string => typeof v === "string")
          : undefined,
      label: props.label,
      kind: "checklist",
      formatValueLabel: (vals) =>
        vals
          .map((id) => options.find((o) => o.value === id)?.label ?? id)
          .join(", "),
    },
  );

  return (
    <ReviewOptions
      id={props.id}
      kind="checklist"
      label={props.label}
      options={options}
      readOnly={readOnly}
      isSelected={(v) => checked.includes(v)}
      onSelect={(v) => {
        if (readOnly) return;
        setChecked(
          checked.includes(v)
            ? checked.filter((id) => id !== v)
            : [...checked, v],
        );
      }}
      className={props.className}
      style={props.style}
    />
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

function Fold(props: {
  readonly title: string;
  readonly badge: string | number;
  readonly defaultOpen: boolean;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly children: ReactNode;
}): ReactElement {
  const [open, setOpen] = useState(props.defaultOpen);
  const panelId = useId();
  return (
    <div
      className={cx("pk-fold", props.className)}
      data-open={open ? "true" : "false"}
      style={props.style}
    >
      <button
        type="button"
        className="pk-fold-summary"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((p) => !p)}
      >
        <span>{props.title}</span>
        <span className="pk-fold-meta">
          <span className="pk-badge">{props.badge}</span>
          <Icon name="chevronDown" className="pk-fold-chevron" />
        </span>
      </button>
      <div
        id={panelId}
        className="pk-fold-panel"
        aria-hidden={!open}
        inert={open ? undefined : true}
      >
        <div className="pk-fold-inner">
          <div className="pk-fold-body">{props.children}</div>
        </div>
      </div>
    </div>
  );
}

export function Sources(props: SourcesProps): ReactElement {
  return (
    <Fold
      title={props.title ?? "Sources"}
      badge={props.items.length}
      defaultOpen={props.defaultOpen ?? false}
      className={props.className}
      style={props.style}
    >
      {props.items.map((item) => (
        <div key={`${item.title}:${item.path ?? ""}`} className="pk-source-row">
          <div className="pk-source-title">{item.title}</div>
          {item.path && <div className="pk-source-path">{item.path}</div>}
          {item.excerpt && <p className="pk-source-excerpt">{item.excerpt}</p>}
        </div>
      ))}
    </Fold>
  );
}

export function Steps(props: StepsProps): ReactElement {
  const doneCount = props.items.filter((item) => item.status === "done").length;
  return (
    <Fold
      title={props.title ?? "Steps"}
      badge={`${doneCount}/${props.items.length}`}
      defaultOpen={props.defaultOpen ?? true}
      className={props.className}
      style={props.style}
    >
      {props.items.map((item) => (
        <div key={`${item.label}:${item.detail ?? ""}`} className="pk-step-row">
          <span
            className="pk-step-dot"
            data-status={item.status ?? "pending"}
          />
          <div>
            <div>{item.label}</div>
            {item.detail && <div className="pk-step-detail">{item.detail}</div>}
          </div>
        </div>
      ))}
    </Fold>
  );
}
