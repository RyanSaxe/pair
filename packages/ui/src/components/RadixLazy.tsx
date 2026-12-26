/**
 * Lazy-split wrappers for the 7 Radix UI primitives re-exported from `@/ui`.
 * Keeps baseline `kit.js` completely free of Radix bytes until a page actually
 * renders Dialog, Popover, Tooltip, Select, Accordion, Switch, or Slider.
 */
import type { ComponentType, ReactElement, ReactNode } from "react";
import { lazy, Suspense } from "react";
import { cx } from "./classNames.ts";
import type {
  AccordionProps,
  DialogProps,
  PopoverProps,
  SelectProps,
  SliderProps,
  SwitchProps,
  TooltipProps,
} from "./RadixPrimitives.tsx";

type RadixModule = typeof import("../radix.ts");

let radixModulePromise: Promise<RadixModule> | null = null;

function loadRadixModule(): Promise<RadixModule> {
  radixModulePromise ??= import("../radix.ts");
  return radixModulePromise;
}

function lazyRadix<P extends object>(
  pick: (m: RadixModule) => ComponentType<P>,
  fallback?: (props: P) => ReactNode,
): (props: P) => ReactElement {
  const LazyComp = lazy(() =>
    loadRadixModule().then((m) => ({ default: pick(m) })),
  );
  return function RadixLazyWrapper(props: P): ReactElement {
    return (
      <Suspense fallback={fallback ? fallback(props) : null}>
        <LazyComp {...props} />
      </Suspense>
    );
  };
}

function FallbackChevron(props: { readonly className?: string }): ReactElement {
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

function selectFallback(props: SelectProps): ReactElement {
  const activeValue = props.value ?? props.defaultValue;
  const matched =
    activeValue === undefined
      ? undefined
      : props.options.find((opt) => opt.value === activeValue);
  const text = matched?.label ?? props.placeholder ?? "Select…";
  const control = (
    <button
      type="button"
      className={cx("pk-select-trigger", props.className)}
      style={props.style}
      data-placeholder={matched ? undefined : ""}
      disabled
    >
      <span>{text}</span>
      <span className="pk-select-icon">
        <FallbackChevron />
      </span>
    </button>
  );
  if (!props.label) return control;
  return (
    <div className="pk-field">
      <span className="pk-field-label">{props.label}</span>
      {control}
    </div>
  );
}

function isAccordionOpen(itemValue: string, props: AccordionProps): boolean {
  const current = props.value ?? props.defaultValue;
  if (Array.isArray(current)) return current.includes(itemValue);
  return current === itemValue;
}

function accordionFallback(props: AccordionProps): ReactElement {
  return (
    <div className={cx("pk-accordion", props.className)} style={props.style}>
      {props.items.map((item, idx) => {
        const itemValue = item.value ?? item.id ?? `item-${idx}`;
        const open = isAccordionOpen(itemValue, props);
        return (
          <div key={itemValue} className="pk-accordion-item">
            <h3 className="pk-accordion-header">
              <button
                type="button"
                className="pk-accordion-trigger"
                data-state={open ? "open" : "closed"}
                disabled
              >
                <span>{item.title}</span>
                <FallbackChevron className="pk-accordion-chevron" />
              </button>
            </h3>
            {open && (
              <div className="pk-accordion-content" data-state="open">
                <div className="pk-accordion-panel">
                  <div className="pk-accordion-inner">
                    <div className="pk-accordion-body">{item.content}</div>
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function switchFallback(props: SwitchProps): ReactElement {
  const checked = Boolean(props.checked ?? props.defaultChecked);
  const hasText = Boolean(props.label || props.description);
  const control = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={props.label ?? "Toggle"}
      data-state={checked ? "checked" : "unchecked"}
      disabled
      className={cx("pk-switch", hasText ? undefined : props.className)}
      style={hasText ? undefined : props.style}
    >
      <span className="pk-switch-thumb" />
    </button>
  );
  if (!hasText) return control;
  return (
    <div className={cx("pk-switch-row", props.className)} style={props.style}>
      {control}
      <div className="pk-switch-text">
        {props.label && <span className="pk-switch-label">{props.label}</span>}
        {props.description && (
          <span className="pk-switch-desc">{props.description}</span>
        )}
      </div>
    </div>
  );
}

function sliderFallback(props: SliderProps): ReactElement {
  const values = props.value ?? props.defaultValue ?? [props.min ?? 0];
  return (
    <div className={cx("pk-slider-wrap", props.className)} style={props.style}>
      {(props.label || props.showValue) && (
        <div className="pk-slider-head">
          {props.label && (
            <span className="pk-slider-label">{props.label}</span>
          )}
          {props.showValue && (
            <span className="pk-slider-val">{values.join(" – ")}</span>
          )}
        </div>
      )}
      <div className="pk-slider">
        <div className="pk-slider-track" />
      </div>
    </div>
  );
}

export const Dialog = lazyRadix<DialogProps>(
  (m) => m.Dialog,
  (p) => p.trigger ?? null,
);
export const Popover = lazyRadix<PopoverProps>(
  (m) => m.Popover,
  (p) => p.trigger,
);
export const Tooltip = lazyRadix<TooltipProps>(
  (m) => m.Tooltip,
  (p) => p.children,
);
export const Select = lazyRadix<SelectProps>((m) => m.Select, selectFallback);
export const Accordion = lazyRadix<AccordionProps>(
  (m) => m.Accordion,
  accordionFallback,
);
export const Switch = lazyRadix<SwitchProps>((m) => m.Switch, switchFallback);
export const Slider = lazyRadix<SliderProps>((m) => m.Slider, sliderFallback);
