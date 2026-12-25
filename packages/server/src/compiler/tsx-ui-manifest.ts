/**
 * Declarative @/ui and @/ui/radix export manifests and prop validation tables.
 */

export const UI_EXPORT_NAMES = [
  "Accordion",
  "Alert",
  "Badge",
  "Button",
  "Callout",
  "Card",
  "Chart",
  "Checklist",
  "CodeView",
  "DataTable",
  "Decision",
  "Diagram",
  "Dialog",
  "Formula",
  "Input",
  "Metric",
  "MetricGrid",
  "Page",
  "Plot",
  "Popover",
  "Progress",
  "Section",
  "Select",
  "Separator",
  "Slider",
  "Sources",
  "Steps",
  "Switch",
  "Table",
  "Tabs",
  "Textarea",
  "Tooltip",
  "annotateElement",
  "useArtifactData",
  "useFeedbackState",
  "useInputMeta",
  "usePageTheme",
] as const;

export const RADIX_EXPORT_NAMES = [
  "Accordion",
  "Dialog",
  "Popover",
  "Select",
  "Slider",
  "Switch",
  "Tooltip",
] as const;

export const UI_VALUE_EXPORTS: ReadonlySet<string> = new Set(UI_EXPORT_NAMES);
export const RADIX_VALUE_EXPORTS: ReadonlySet<string> = new Set(
  RADIX_EXPORT_NAMES,
);
export const UI_COMPONENT_EXPORTS: ReadonlySet<string> = new Set(
  UI_EXPORT_NAMES.filter((name) => /^[A-Z]/.test(name)),
);
export const UI_MODULE_SPECIFIERS: ReadonlySet<string> = new Set([
  "@/ui",
  "@ryansaxe/pair-ui",
  "@pair-mcp/sdk",
]);
export const RADIX_MODULE_SPECIFIERS: ReadonlySet<string> = new Set([
  "@/ui/radix",
  "@ryansaxe/pair-ui/radix",
]);

export interface ParsedAttr {
  readonly name: string;
  readonly stringValue: string | null;
  readonly exprText: string | null;
}

export interface ParsedTag {
  readonly canonical: string;
  readonly localName: string;
  readonly attrs: ReadonlyMap<string, ParsedAttr>;
  readonly hasChildren: boolean;
  readonly closeEnd: number;
}

export type AddFinding = (key: string, msg: string) => void;

export interface PropRule {
  readonly badProps?: Readonly<Record<string, string>>;
  readonly allowedTones?: ReadonlySet<string>;
  readonly allowedVariants?: ReadonlySet<string>;
  readonly allowedSizes?: ReadonlySet<string>;
  readonly childrenHint?: {
    readonly requiredProp: string;
    readonly msg: string;
  };
}

const FULL_TONES = new Set(["default", "accent", "ok", "warn", "danger"]);
const ACCENT_TONES = new Set(["accent", "ok", "warn", "danger"]);
const BUTTON_VARIANTS = new Set([
  "default",
  "primary",
  "secondary",
  "outline",
  "ghost",
  "destructive",
]);
const BUTTON_SIZES = new Set(["sm", "md", "lg"]);

function mapBad(
  keys: readonly string[],
  template: string,
): Record<string, string> {
  return Object.fromEntries(keys.map((k) => [k, template.replace("$", k)]));
}

export const UI_PROP_RULES: Readonly<Record<string, PropRule>> = {
  Table: {
    badProps: {
      columns:
        '<Table> wraps HTML children (<thead>/<tbody>) and ignores "columns". Use <DataTable columns={[{ key, header }]} rows={...} /> for structured data.',
      ...mapBad(
        ["rows", "data", "headers"],
        '<Table> wraps HTML children and ignores "$". Use <DataTable columns={[{ key, header }]} rows={...} />.',
      ),
    },
  },
  DataTable: {
    badProps: {
      data: '<DataTable> takes "rows" instead of "data" (passing "data" leaves rows undefined).',
    },
  },
  Callout: {
    badProps: mapBad(
      ["variant", "type", "severity", "color"],
      '<Callout> uses tone="default" | "accent" | "ok" | "warn" | "danger", not "$".',
    ),
    allowedTones: FULL_TONES,
  },
  Alert: {
    badProps: mapBad(
      ["variant", "type", "severity", "color"],
      '<Alert> uses tone="default" | "accent" | "ok" | "warn" | "danger", not "$".',
    ),
    allowedTones: FULL_TONES,
  },
  Badge: {
    badProps: mapBad(
      ["variant", "type", "color"],
      '<Badge> uses tone="default" | "accent" | "ok" | "warn" | "danger", not "$".',
    ),
    allowedTones: FULL_TONES,
  },
  Progress: {
    badProps: mapBad(
      ["variant", "color"],
      '<Progress> uses tone="accent" | "ok" | "warn" | "danger", not "$".',
    ),
    allowedTones: ACCENT_TONES,
  },
  Button: {
    badProps: mapBad(
      ["tone", "color"],
      '<Button> uses "variant" ("default" | "primary" | "secondary" | "outline" | "ghost" | "destructive"), not "$".',
    ),
    allowedVariants: BUTTON_VARIANTS,
    allowedSizes: BUTTON_SIZES,
  },
  Diagram: {
    badProps: mapBad(
      ["code", "chart", "definition", "mermaid"],
      '<Diagram> requires "source" (Mermaid string), not "$".',
    ),
    childrenHint: {
      requiredProp: "source",
      msg: '<Diagram> takes source="..." instead of JSX children.',
    },
  },
  Chart: {
    badProps: {
      options:
        '<Chart> requires singular "option" (EChartsOption), not "options".',
      ...mapBad(
        ["config", "spec"],
        '<Chart> requires "option" (EChartsOption), not "$".',
      ),
    },
  },
  Plot: {
    badProps: mapBad(
      ["options", "spec", "marks"],
      '<Plot> requires render={(Plot, width, theme) => ...}, not "$".',
    ),
    childrenHint: {
      requiredProp: "render",
      msg: "<Plot> takes render={(Plot, width, theme) => ...} instead of JSX children.",
    },
  },
  CodeView: {
    badProps: {
      ...mapBad(
        ["source", "content", "value"],
        '<CodeView> takes "code" (or "before" + "after"), not "$".',
      ),
      lang: '<CodeView> uses "language", not "lang".',
      ...mapBad(
        ["filename", "path"],
        '<CodeView> uses "file" or "title", not "$".',
      ),
      ...mapBad(
        ["old", "original", "modified"],
        '<CodeView> uses "before" and "after" for diffs, not "$".',
      ),
    },
    childrenHint: {
      requiredProp: "code",
      msg: '<CodeView> takes code="..." (or before/after) instead of JSX children.',
    },
  },
  Formula: {
    badProps: mapBad(
      ["latex", "expression", "formula", "source"],
      '<Formula> requires "tex", not "$".',
    ),
    childrenHint: {
      requiredProp: "tex",
      msg: '<Formula> takes tex="..." instead of JSX children.',
    },
  },
  Tabs: {
    badProps: {
      items: '<Tabs> requires tabs={[{ id, label, content }]}, not "items".',
      defaultValue: '<Tabs> uses "defaultTab", not "defaultValue".',
    },
    childrenHint: {
      requiredProp: "tabs",
      msg: "<Tabs> takes tabs={[{ id, label, content }]} instead of JSX children.",
    },
  },
  Decision: {
    badProps: {
      ...mapBad(
        ["choices", "items"],
        '<Decision> requires "options", not "$".',
      ),
      ...mapBad(
        ["title", "question", "prompt"],
        '<Decision> uses "label" for the prompt heading, not "$".',
      ),
      name: '<Decision> requires "id" (used as the feedback key), not "name".',
      defaultValue:
        '<Decision> must not pass "defaultValue" because decisions start unselected so the reviewer chooses. Put your recommendation in the option description instead.',
    },
  },
  Checklist: {
    badProps: {
      ...mapBad(
        ["tasks", "options", "choices"],
        '<Checklist> requires "items", not "$".',
      ),
      title: '<Checklist> uses "label" for the heading, not "title".',
      name: '<Checklist> requires "id" (used as the feedback key), not "name".',
      defaultValue:
        '<Checklist> uses "defaultChecked" (string[]), not "defaultValue".',
    },
  },
  Sources: {
    badProps: { sources: '<Sources> requires "items", not "sources".' },
  },
  Steps: { badProps: { steps: '<Steps> requires "items", not "steps".' } },
  Select: {
    badProps: {
      items: '<Select> requires "options", not "items".',
      onChange: '<Select> uses "onValueChange", not "onChange".',
    },
    childrenHint: {
      requiredProp: "options",
      msg: "<Select> takes options={[{ value, label }]} instead of JSX children.",
    },
  },
  Accordion: {
    badProps: { sections: '<Accordion> requires "items", not "sections".' },
    childrenHint: {
      requiredProp: "items",
      msg: "<Accordion> takes items={[{ value, title, content }]} instead of JSX children.",
    },
  },
  Slider: {
    badProps: { onChange: '<Slider> uses "onValueChange", not "onChange".' },
  },
  Switch: {
    badProps: { onChange: '<Switch> uses "onCheckedChange", not "onChange".' },
  },
  Dialog: {
    badProps: { onClose: '<Dialog> uses "onOpenChange", not "onClose".' },
  },
  Popover: {
    badProps: {
      content:
        '<Popover> renders its popup from JSX children and takes "trigger", not "content".',
    },
  },
  Tooltip: {
    badProps: mapBad(
      ["text", "label", "title"],
      '<Tooltip> requires "content", not "$".',
    ),
  },
  Input: {
    badProps: {
      onValueChange:
        '<Input> uses standard React "onChange", not "onValueChange".',
      ...mapBad(["helperText", "description"], '<Input> uses "hint", not "$".'),
    },
  },
  Textarea: {
    badProps: {
      onValueChange:
        '<Textarea> uses standard React "onChange", not "onValueChange".',
      ...mapBad(
        ["helperText", "description"],
        '<Textarea> uses "hint", not "$".',
      ),
    },
  },
  Page: {
    badProps: { description: '<Page> uses "subtitle", not "description".' },
  },
  Card: {
    badProps: { description: '<Card> uses "subtitle", not "description".' },
  },
  Section: {
    badProps: { subtitle: '<Section> uses "description", not "subtitle".' },
  },
  Metric: { badProps: { title: '<Metric> uses "label", not "title".' } },
};
