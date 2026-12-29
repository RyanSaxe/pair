/**
 * Accessible Radix UI primitives for @/ui (lazy-split into `radix.js`):
 * Dialog, Popover, Tooltip, Select, Accordion, Switch, and Slider.
 */
import {
  Accordion as RadixAccordion,
  Dialog as RadixDialog,
  Popover as RadixPopover,
  Select as RadixSelect,
  Slider as RadixSlider,
  Switch as RadixSwitch,
  Tooltip as RadixTooltip,
} from "radix-ui";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { isValidElement, useId, useState } from "react";
import { cx, FieldFrame, Icon } from "./shared.tsx";

function renderButtonTrigger(
  Trigger: typeof RadixDialog.Trigger | typeof RadixPopover.Trigger,
  trigger: ReactNode,
): ReactElement | null {
  if (!trigger) return null;
  if (isValidElement(trigger)) return <Trigger asChild>{trigger}</Trigger>;
  return (
    <Trigger className="pk-btn" data-variant="outline">
      {trigger}
    </Trigger>
  );
}

export interface DialogProps {
  trigger?: ReactNode;
  title?: string;
  description?: string;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export function Dialog(props: DialogProps): ReactElement {
  return (
    <RadixDialog.Root
      open={props.open}
      defaultOpen={props.defaultOpen}
      onOpenChange={props.onOpenChange}
    >
      {renderButtonTrigger(RadixDialog.Trigger, props.trigger)}
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="pk-dialog-overlay" />
        <RadixDialog.Content
          className={cx("pk-dialog-content", props.className)}
          style={props.style}
          {...(props.description ? {} : { "aria-describedby": undefined })}
        >
          <div className="pk-dialog-head">
            <div>
              <RadixDialog.Title
                className={props.title ? "pk-dialog-title" : "pk-sr-only"}
              >
                {props.title ?? "Dialog"}
              </RadixDialog.Title>
              {props.description && (
                <RadixDialog.Description className="pk-dialog-desc">
                  {props.description}
                </RadixDialog.Description>
              )}
            </div>
            <RadixDialog.Close
              className="pk-dialog-close"
              aria-label="Close dialog"
            >
              <Icon name="close" />
            </RadixDialog.Close>
          </div>
          <div className="pk-dialog-body">{props.children}</div>
          {props.footer && <div className="pk-dialog-foot">{props.footer}</div>}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export interface PopoverProps {
  trigger: ReactNode;
  children?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  className?: string;
  style?: CSSProperties;
}

export function Popover(props: PopoverProps): ReactElement {
  return (
    <RadixPopover.Root
      open={props.open}
      defaultOpen={props.defaultOpen}
      onOpenChange={props.onOpenChange}
    >
      {renderButtonTrigger(RadixPopover.Trigger, props.trigger)}
      <RadixPopover.Portal>
        <RadixPopover.Content
          className={cx("pk-popover-content", props.className)}
          style={props.style}
          side={props.side ?? "bottom"}
          align={props.align ?? "center"}
          sideOffset={props.sideOffset ?? 6}
        >
          {props.children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}

export interface TooltipProps {
  content: ReactNode;
  children?: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  sideOffset?: number;
  delayDuration?: number;
  className?: string;
  style?: CSSProperties;
}

export function Tooltip(props: TooltipProps): ReactElement {
  return (
    <RadixTooltip.Provider delayDuration={props.delayDuration ?? 250}>
      <RadixTooltip.Root>
        <RadixTooltip.Trigger asChild>
          {isValidElement(props.children) ? (
            props.children
          ) : (
            <span>{props.children}</span>
          )}
        </RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            className={cx("pk-tooltip-content", props.className)}
            style={props.style}
            side={props.side ?? "top"}
            sideOffset={props.sideOffset ?? 6}
          >
            {props.content}
            <RadixTooltip.Arrow className="pk-tooltip-arrow" />
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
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

  return (
    <FieldFrame fieldId={triggerId} label={props.label}>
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
            <Icon name="chevronDown" />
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
                    <Icon name="check" />
                  </RadixSelect.ItemIndicator>
                  <RadixSelect.ItemText>{opt.label}</RadixSelect.ItemText>
                </RadixSelect.Item>
              ))}
            </RadixSelect.Viewport>
          </RadixSelect.Content>
        </RadixSelect.Portal>
      </RadixSelect.Root>
    </FieldFrame>
  );
}

export interface AccordionItemSpec {
  value?: string;
  id?: string;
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

function renderAccordionItems(
  items: readonly AccordionItemSpec[],
): ReactElement[] {
  return items.map((item, idx) => {
    const itemValue = item.value ?? item.id ?? `item-${idx}`;
    return (
      <RadixAccordion.Item
        key={itemValue}
        value={itemValue}
        disabled={item.disabled}
        className="pk-accordion-item"
      >
        <RadixAccordion.Header className="pk-accordion-header">
          <RadixAccordion.Trigger className="pk-accordion-trigger">
            <span>{item.title}</span>
            <Icon name="chevronDown" className="pk-accordion-chevron" />
          </RadixAccordion.Trigger>
        </RadixAccordion.Header>
        <RadixAccordion.Content forceMount className="pk-accordion-content">
          <div className="pk-accordion-panel">
            <div className="pk-accordion-inner">
              <div className="pk-accordion-body">{item.content}</div>
            </div>
          </div>
        </RadixAccordion.Content>
      </RadixAccordion.Item>
    );
  });
}

export function Accordion(props: AccordionProps): ReactElement {
  const shared = {
    className: cx("pk-accordion", props.className),
    style: props.style,
  };
  const children = renderAccordionItems(props.items);
  if (props.type === "multiple") {
    return (
      <RadixAccordion.Root
        {...shared}
        type="multiple"
        value={Array.isArray(props.value) ? props.value : undefined}
        defaultValue={
          Array.isArray(props.defaultValue) ? props.defaultValue : undefined
        }
        onValueChange={props.onValueChange}
      >
        {children}
      </RadixAccordion.Root>
    );
  }
  return (
    <RadixAccordion.Root
      {...shared}
      type="single"
      collapsible={props.collapsible ?? true}
      value={typeof props.value === "string" ? props.value : undefined}
      defaultValue={
        typeof props.defaultValue === "string" ? props.defaultValue : undefined
      }
      onValueChange={props.onValueChange}
    >
      {children}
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
  const hasText = Boolean(props.label || props.description);
  const control = (
    <RadixSwitch.Root
      id={switchId}
      checked={props.checked}
      defaultChecked={props.defaultChecked}
      onCheckedChange={props.onCheckedChange}
      disabled={props.disabled}
      name={props.name}
      className={cx("pk-switch", hasText ? undefined : props.className)}
      style={hasText ? undefined : props.style}
    >
      <RadixSwitch.Thumb className="pk-switch-thumb" />
    </RadixSwitch.Root>
  );
  if (!hasText) return control;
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

function SliderHead(props: {
  readonly label?: string;
  readonly showValue?: boolean;
  readonly values: readonly number[];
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
  } = props;
  const fallbackValues = defaultValue ?? [min];
  const [internal, setInternal] = useState<number[]>(fallbackValues);
  const currentValues = value ?? internal;
  const thumbKeys = currentValues.map((_v, idx) => `thumb-${idx}`);
  const thumbAriaLabel =
    props["aria-label"] ?? (props["aria-labelledby"] ? undefined : label);

  return (
    <div className={cx("pk-slider-wrap", props.className)} style={props.style}>
      <SliderHead label={label} showValue={showValue} values={currentValues} />
      <RadixSlider.Root
        className="pk-slider"
        value={value}
        defaultValue={fallbackValues}
        onValueChange={(next) => {
          setInternal(next);
          onValueChange?.(next);
        }}
        min={min}
        max={max}
        step={step}
        disabled={props.disabled}
        name={props.name}
      >
        <RadixSlider.Track className="pk-slider-track">
          <RadixSlider.Range className="pk-slider-range" />
        </RadixSlider.Track>
        {thumbKeys.map((key) => (
          <RadixSlider.Thumb
            key={key}
            className="pk-slider-thumb"
            aria-label={thumbAriaLabel}
            aria-labelledby={props["aria-labelledby"]}
            aria-valuetext={props["aria-valuetext"]}
          />
        ))}
      </RadixSlider.Root>
    </div>
  );
}
