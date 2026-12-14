/**
 * Lazy-split wrappers for the 7 Radix UI primitives re-exported from `@/ui`.
 * Keeps baseline `kit.js` completely free of Radix bytes until a page actually
 * renders Dialog, Popover, Tooltip, Select, Accordion, Switch, or Slider.
 */
import type { ReactElement } from "react";
import { lazy, Suspense } from "react";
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

const LazyDialog = lazy(() =>
  loadRadixModule().then((m) => ({ default: m.Dialog })),
);
const LazyPopover = lazy(() =>
  loadRadixModule().then((m) => ({ default: m.Popover })),
);
const LazyTooltip = lazy(() =>
  loadRadixModule().then((m) => ({ default: m.Tooltip })),
);
const LazySelect = lazy(() =>
  loadRadixModule().then((m) => ({ default: m.Select })),
);
const LazyAccordion = lazy(() =>
  loadRadixModule().then((m) => ({ default: m.Accordion })),
);
const LazySwitch = lazy(() =>
  loadRadixModule().then((m) => ({ default: m.Switch })),
);
const LazySlider = lazy(() =>
  loadRadixModule().then((m) => ({ default: m.Slider })),
);

export function Dialog(props: DialogProps): ReactElement {
  return (
    <Suspense fallback={props.trigger ?? null}>
      <LazyDialog {...props} />
    </Suspense>
  );
}

export function Popover(props: PopoverProps): ReactElement {
  return (
    <Suspense fallback={props.trigger}>
      <LazyPopover {...props} />
    </Suspense>
  );
}

export function Tooltip(props: TooltipProps): ReactElement {
  return (
    <Suspense fallback={props.children}>
      <LazyTooltip {...props} />
    </Suspense>
  );
}

export function Select(props: SelectProps): ReactElement {
  return (
    <Suspense fallback={null}>
      <LazySelect {...props} />
    </Suspense>
  );
}

export function Accordion(props: AccordionProps): ReactElement {
  return (
    <Suspense fallback={null}>
      <LazyAccordion {...props} />
    </Suspense>
  );
}

export function Switch(props: SwitchProps): ReactElement {
  return (
    <Suspense fallback={null}>
      <LazySwitch {...props} />
    </Suspense>
  );
}

export function Slider(props: SliderProps): ReactElement {
  return (
    <Suspense fallback={null}>
      <LazySlider {...props} />
    </Suspense>
  );
}
