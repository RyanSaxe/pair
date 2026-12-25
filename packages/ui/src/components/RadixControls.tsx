/**
 * Accessible Radix UI form and disclosure controls for @/ui (lazy-split into
 * `radix.js`): Select, Accordion, Switch, and Slider.
 */
import {
  Accordion as RadixAccordion,
  Select as RadixSelect,
  Slider as RadixSlider,
  Switch as RadixSwitch,
} from "radix-ui";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { useId, useState } from "react";
import { cx } from "./classNames.ts";

function ChevronDownIcon(props: { className?: string }): ReactElement {
  return (
    <svg
      className={props.className}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

function CheckIcon(): ReactElement {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 8.5L6.5 11.5L12.5 4.5" />
    </svg>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  options: readonly SelectOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  placeholder?: string;
  label?: string;
  disabled?: boolean;
  name?: string;
  id?: string;
  className?: string;
  style?: CSSProperties;
}

export function Select(props: SelectProps): ReactElement {
  const generatedId = useId();
  const triggerId = props.id ?? generatedId;

  const control = (
    <RadixSelect.Root
      value={props.value}
      defaultValue={props.defaultValue}
      onValueChange={props.onValueChange}
      disabled={props.disabled}
      name={props.name}
    >
      <RadixSelect.Trigger
        id={triggerId}
        className={cx("pk-select-trigger", props.className)}
        style={props.style}
      >
        <RadixSelect.Value placeholder={props.placeholder ?? "Select…"} />
        <RadixSelect.Icon className="pk-select-icon">
          <ChevronDownIcon />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          className="pk-select-content"
          position="popper"
          sideOffset={4}
        >
          <RadixSelect.Viewport className="pk-select-viewport">
            {props.options.map((opt) => (
              <RadixSelect.Item
                key={opt.value}
                value={opt.value}
                disabled={opt.disabled}
                className="pk-select-item"
              >
                <RadixSelect.ItemIndicator className="pk-select-check">
                  <CheckIcon />
                </RadixSelect.ItemIndicator>
                <RadixSelect.ItemText>{opt.label}</RadixSelect.ItemText>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );

  if (!props.label) return control;

  return (
    <div className="pk-field">
      <label className="pk-field-label" htmlFor={triggerId}>
        {props.label}
      </label>
      {control}
    </div>
  );
}

export interface AccordionItemSpec {
  value: string;
  title: ReactNode;
  content: ReactNode;
  disabled?: boolean;
}

export interface AccordionProps {
  items: readonly AccordionItemSpec[];
  type?: "single" | "multiple";
  collapsible?: boolean;
  defaultValue?: string | string[];
  value?: string | string[];
  onValueChange?: (value: string | string[]) => void;
  className?: string;
  style?: CSSProperties;
}

function AccordionItems(props: {
  items: readonly AccordionItemSpec[];
}): ReactElement {
  return (
    <>
      {props.items.map((item) => (
        <RadixAccordion.Item
          key={item.value}
          value={item.value}
          disabled={item.disabled}
          className="pk-accordion-item"
        >
          <RadixAccordion.Header className="pk-accordion-header">
            <RadixAccordion.Trigger className="pk-accordion-trigger">
              <span>{item.title}</span>
              <ChevronDownIcon className="pk-accordion-chevron" />
            </RadixAccordion.Trigger>
          </RadixAccordion.Header>
          <RadixAccordion.Content className="pk-accordion-content">
            <div className="pk-accordion-body">{item.content}</div>
          </RadixAccordion.Content>
        </RadixAccordion.Item>
      ))}
    </>
  );
}

function asStringOrUndefined(
  val: string | string[] | undefined,
): string | undefined {
  return typeof val === "string" ? val : undefined;
}

function asStringListOrUndefined(
  val: string | string[] | undefined,
): string[] | undefined {
  return Array.isArray(val) ? val : undefined;
}

export function Accordion(props: AccordionProps): ReactElement {
  if (props.type === "multiple") {
    return (
      <RadixAccordion.Root
        type="multiple"
        value={asStringListOrUndefined(props.value)}
        defaultValue={asStringListOrUndefined(props.defaultValue)}
        onValueChange={props.onValueChange}
        className={cx("pk-accordion", props.className)}
        style={props.style}
      >
        <AccordionItems items={props.items} />
      </RadixAccordion.Root>
    );
  }

  return (
    <RadixAccordion.Root
      type="single"
      collapsible={props.collapsible ?? true}
      value={asStringOrUndefined(props.value)}
      defaultValue={asStringOrUndefined(props.defaultValue)}
      onValueChange={props.onValueChange}
      className={cx("pk-accordion", props.className)}
      style={props.style}
    >
      <AccordionItems items={props.items} />
    </RadixAccordion.Root>
  );
}

export interface SwitchProps {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  label?: string;
  description?: string;
  disabled?: boolean;
  id?: string;
  name?: string;
  className?: string;
  style?: CSSProperties;
}

export function Switch(props: SwitchProps): ReactElement {
  const generatedId = useId();
  const switchId = props.id ?? generatedId;
  const control = (
    <RadixSwitch.Root
      id={switchId}
      checked={props.checked}
      defaultChecked={props.defaultChecked}
      onCheckedChange={props.onCheckedChange}
      disabled={props.disabled}
      name={props.name}
      className={cx(
        "pk-switch",
        props.label || props.description ? undefined : props.className,
      )}
      style={props.label || props.description ? undefined : props.style}
    >
      <RadixSwitch.Thumb className="pk-switch-thumb" />
    </RadixSwitch.Root>
  );

  if (!props.label && !props.description) return control;

  return (
    <div className={cx("pk-switch-row", props.className)} style={props.style}>
      {control}
      <div className="pk-switch-text">
        {props.label && (
          <label className="pk-switch-label" htmlFor={switchId}>
            {props.label}
          </label>
        )}
        {props.description && (
          <span className="pk-switch-desc">{props.description}</span>
        )}
      </div>
    </div>
  );
}

export interface SliderProps {
  value?: number[];
  defaultValue?: number[];
  onValueChange?: (value: number[]) => void;
  min?: number;
  max?: number;
  step?: number;
  label?: string;
  showValue?: boolean;
  disabled?: boolean;
  name?: string;
  className?: string;
  style?: CSSProperties;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-valuetext"?: string;
}

function SliderHeader(props: {
  label?: string;
  showValue?: boolean;
  values: readonly number[];
}): ReactElement | null {
  if (!props.label && !props.showValue) return null;
  return (
    <div className="pk-slider-head">
      {props.label && <span className="pk-slider-label">{props.label}</span>}
      {props.showValue && (
        <span className="pk-slider-val">{props.values.join(" – ")}</span>
      )}
    </div>
  );
}

export function Slider(props: SliderProps): ReactElement {
  const {
    min = 0,
    max = 100,
    step = 1,
    value,
    defaultValue,
    onValueChange,
    label,
    showValue,
    disabled,
    name,
    className,
    style,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledBy,
    "aria-valuetext": ariaValueText,
  } = props;
  const fallbackValues = defaultValue ?? [min];
  const [internal, setInternal] = useState<number[]>(fallbackValues);
  const currentValues = value ?? internal;
  const thumbKeys = currentValues.map((_v, idx) => `thumb-${idx}`);
  const thumbAriaLabel = ariaLabel ?? (ariaLabelledBy ? undefined : label);

  const handleChange = (next: number[]): void => {
    setInternal(next);
    onValueChange?.(next);
  };

  return (
    <div className={cx("pk-slider-wrap", className)} style={style}>
      <SliderHeader
        label={label}
        showValue={showValue}
        values={currentValues}
      />
      <RadixSlider.Root
        className="pk-slider"
        value={value}
        defaultValue={fallbackValues}
        onValueChange={handleChange}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        name={name}
      >
        <RadixSlider.Track className="pk-slider-track">
          <RadixSlider.Range className="pk-slider-range" />
        </RadixSlider.Track>
        {thumbKeys.map((key) => (
          <RadixSlider.Thumb
            key={key}
            className="pk-slider-thumb"
            aria-label={thumbAriaLabel}
            aria-labelledby={ariaLabelledBy}
            aria-valuetext={ariaValueText}
          />
        ))}
      </RadixSlider.Root>
    </div>
  );
}
