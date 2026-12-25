/**
 * Lazy-split wrappers for the 7 Radix UI primitives re-exported from `@/ui`.
 * Keeps baseline `kit.js` completely free of Radix bytes until a page actually
 * renders Dialog, Popover, Tooltip, Select, Accordion, Switch, or Slider.
 */
import type { ComponentType, ReactElement, ReactNode } from "react";
import { lazy, Suspense } from "react";
import type {
  AccordionProps,
  SelectProps,
  SliderProps,
  SwitchProps,
} from "./RadixControls.tsx";
import type {
  DialogProps,
  PopoverProps,
  TooltipProps,
} from "./RadixOverlays.tsx";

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
export const Select = lazyRadix<SelectProps>((m) => m.Select);
export const Accordion = lazyRadix<AccordionProps>((m) => m.Accordion);
export const Switch = lazyRadix<SwitchProps>((m) => m.Switch);
export const Slider = lazyRadix<SliderProps>((m) => m.Slider);
