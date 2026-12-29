/**
 * Direct subpath entrypoint for `@ryansaxe/pair-ui/radix` (`@/ui/radix`,
 * bundled to `dist/vendor/radix.js`). Exports all 7 accessible Radix UI
 * primitives synchronously without the lazy wrapper used by `@/ui`.
 */
export {
  Accordion,
  Dialog,
  Popover,
  Select,
  Slider,
  Switch,
  Tooltip,
  type AccordionItemSpec,
  type AccordionProps,
  type DialogProps,
  type PopoverProps,
  type SelectOption,
  type SelectProps,
  type SliderProps,
  type SwitchProps,
  type TooltipProps,
} from "./components/RadixPrimitives.tsx";
