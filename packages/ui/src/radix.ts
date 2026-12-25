/**
 * Direct subpath entrypoint for `@ryansaxe/pair-ui/radix` (`@/ui/radix`,
 * bundled to `dist/vendor/radix.js`). Exports all 7 accessible Radix UI
 * primitives synchronously without the lazy wrapper used by `@/ui`.
 */
export {
  Accordion,
  Select,
  Slider,
  Switch,
  type AccordionItemSpec,
  type AccordionProps,
  type SelectOption,
  type SelectProps,
  type SliderProps,
  type SwitchProps,
} from "./components/RadixControls.tsx";
export {
  Dialog,
  Popover,
  Tooltip,
  type DialogProps,
  type PopoverProps,
  type TooltipProps,
} from "./components/RadixOverlays.tsx";
