/**
 * Declarative @/ui and @/ui/radix export manifests and prop validation tables.
 */

export const VENDOR_IMPORT_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ["react", "react.js"],
  ["react/jsx-runtime", "react-jsx-runtime.js"],
  ["react-dom/client", "react-dom-client.js"],
  ["lucide-react", "lucide-react.js"],
  ["echarts", "echarts.js"],
  ["@observablehq/plot", "plot.js"],
  ["pele", "pele.js"],
  ["temml", "temml.js"],
  ["@/ui", "kit.js"],
  ["@ryansaxe/pair-ui", "kit.js"],
  ["@pair-mcp/sdk", "kit.js"],
  ["@/ui/radix", "radix.js"],
  ["@ryansaxe/pair-ui/radix", "radix.js"],
];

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
  UI_EXPORT_NAMES.filter((n) => /^[A-Z]/.test(n)),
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

interface PropRule {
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
const FULL_TONE_LIST = '"default" | "accent" | "ok" | "warn" | "danger"';

const mapBad = (keys: readonly string[], tpl: string): Record<string, string> =>
  Object.fromEntries(keys.map((k) => [k, tpl.replace("$", k)]));

const toneRule = (
  tag: string,
  bad: readonly string[],
  tones: ReadonlySet<string> = FULL_TONES,
): PropRule => ({
  badProps: mapBad(
    bad,
    `<${tag}> uses tone=${tones === FULL_TONES ? FULL_TONE_LIST : '"accent" | "ok" | "warn" | "danger"'}, not "$".`,
  ),
  allowedTones: tones,
});

const inputLikeRule = (tag: string): PropRule => ({
  badProps: {
    onValueChange: `<${tag}> uses standard React "onChange", not "onValueChange".`,
    ...mapBad(["helperText", "description"], `<${tag}> uses "hint", not "$".`),
  },
});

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
  Callout: toneRule("Callout", ["variant", "type", "severity", "color"]),
  Alert: toneRule("Alert", ["variant", "type", "severity", "color"]),
  Badge: toneRule("Badge", ["variant", "type", "color"]),
  Progress: toneRule("Progress", ["variant", "color"], ACCENT_TONES),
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
  Input: inputLikeRule("Input"),
  Textarea: inputLikeRule("Textarea"),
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

const SURFACE_TEXT_SUGGESTIONS: Readonly<Record<string, string>> = {
  "text-muted": "text-muted-foreground",
  "text-secondary": "text-secondary-foreground or text-muted-foreground",
  "text-card": "text-card-foreground or text-foreground",
  "text-popover": "text-popover-foreground or text-foreground",
  "text-background": "text-foreground",
};

const TEXT_BG_TOKENS = new Set([
  "bg-foreground",
  "bg-muted-foreground",
  "bg-card-foreground",
  "bg-popover-foreground",
  "bg-secondary-foreground",
]);

const UNMAPPED_TOKEN_SUGGESTIONS: Readonly<Record<string, string>> = {
  "bg-surface": "bg-card or bg-muted",
  "text-surface": "text-foreground or text-muted-foreground",
  "bg-page": "bg-background",
  "bg-canvas": "bg-background",
  "bg-wash": "bg-muted or bg-secondary",
  "bg-raise": "bg-popover or bg-card",
  "bg-elevated": "bg-popover or bg-card",
  "bg-subtle": "bg-muted",
  "bg-ink": "bg-popover or bg-card",
  "bg-panel": "bg-card or bg-popover",
  "text-fg": "text-foreground",
  "text-fg-2": "text-muted-foreground",
  "text-fg-3": "text-muted-foreground",
  "text-subtle": "text-muted-foreground",
  "border-line": "border-border",
  "border-line-2": "border-input",
  "border-subtle": "border-border",
  "border-surface": "border-border",
  "text-ok": "text-success",
  "bg-ok": "bg-success",
  "text-warn": "text-warning",
  "bg-warn": "bg-warning",
  "text-danger": "text-destructive",
  "bg-danger": "bg-destructive",
  "text-error": "text-destructive",
  "bg-error": "bg-destructive",
  "text-red": "text-destructive",
  "bg-red": "bg-destructive",
  "text-note": "text-primary",
  "bg-note": "bg-primary",
  "text-info": "text-primary",
  "bg-info": "bg-primary",
  "text-success-foreground": "text-foreground or text-primary-foreground",
  "text-warning-foreground": "text-foreground or text-primary-foreground",
};

const FIXED_COLOR_RE =
  /^(?:bg-white|bg-black|text-black|bg-(?:gray|slate|zinc|neutral|stone)-(?:50|100|900|950)|text-(?:gray|slate|zinc|neutral|stone)-(?:700|800|900|950))$/;

const countFmt = (n: number): string => (n > 1 ? ` (${n}x)` : "");

function stripVariantAndOpacity(raw: string) {
  const parts = raw.split(":");
  const utility = parts.at(-1) ?? raw;
  const slash = utility.indexOf("/");
  return {
    base: slash === -1 ? utility : utility.slice(0, slash),
    hasDarkVariant: parts.slice(0, -1).includes("dark"),
  };
}

function matchTokenFinding(
  parsed: { readonly base: string; readonly hasDarkVariant: boolean },
  dark: { readonly hasDarkBg: boolean; readonly hasDarkText: boolean },
) {
  const { base, hasDarkVariant } = parsed;
  const surfaceHint = SURFACE_TEXT_SUGGESTIONS[base];
  if (surfaceHint) {
    return {
      severity: "warning" as const,
      key: `surface-text:${base}`,
      format: (n: number) =>
        `Class "${base}"${countFmt(n)} paints a surface wash token as text color (very low contrast). Use "${surfaceHint}" instead.`,
    };
  }
  if (TEXT_BG_TOKENS.has(base)) {
    return {
      severity: "warning" as const,
      key: `text-bg:${base}`,
      format: (n: number) =>
        `Class "${base}"${countFmt(n)} uses a text ink token as a background fill. Use a surface token such as "bg-card", "bg-muted", or "bg-secondary".`,
    };
  }
  const unmappedHint = UNMAPPED_TOKEN_SUGGESTIONS[base];
  if (unmappedHint) {
    return {
      severity: "error" as const,
      key: `unmapped:${base}`,
      format: (n: number) =>
        `Class "${base}"${countFmt(n)} is not a mapped @/ui Tailwind color token and emits no CSS. Use "${unmappedHint}" instead.`,
    };
  }
  const paired =
    (base.startsWith("bg-") && dark.hasDarkBg) ||
    (base.startsWith("text-") && dark.hasDarkText);
  if (!hasDarkVariant && !paired && FIXED_COLOR_RE.test(base)) {
    return {
      severity: "warning" as const,
      key: `fixed-color:${base}`,
      format: (n: number) =>
        `Class "${base}"${countFmt(n)} hardcodes a fixed light/dark color without a paired "dark:" variant in the same className. Prefer theme tokens ("bg-card", "bg-muted", "text-foreground") or pair with "dark:...".`,
    };
  }
  return null;
}

export function collectClassNameFindings(
  groups: readonly (readonly string[])[],
): { readonly errors: string[]; readonly warnings: string[] } {
  const errors = new Map<
    string,
    { format: (n: number) => string; count: number }
  >();
  const warnings = new Map<
    string,
    { format: (n: number) => string; count: number }
  >();
  for (const literals of groups) {
    const parsed = literals
      .join(" ")
      .split(/\s+/)
      .filter(Boolean)
      .map(stripVariantAndOpacity);
    const dark = {
      hasDarkBg: parsed.some(
        (p) => p.hasDarkVariant && p.base.startsWith("bg-"),
      ),
      hasDarkText: parsed.some(
        (p) => p.hasDarkVariant && p.base.startsWith("text-"),
      ),
    };
    for (const item of parsed) {
      const m = matchTokenFinding(item, dark);
      if (!m) continue;
      const bag = m.severity === "error" ? errors : warnings;
      const existing = bag.get(m.key);
      if (existing) existing.count += 1;
      else bag.set(m.key, { format: m.format, count: 1 });
    }
  }
  return {
    errors: [...errors.values()].map((h) => h.format(h.count)),
    warnings: [...warnings.values()].map((h) => h.format(h.count)),
  };
}

function skipWsAndJsxComments(source: string, start: number): number {
  let pos = start;
  while (pos < source.length) {
    pos += /^\s*/.exec(source.slice(pos))?.[0].length ?? 0;
    if (!source.startsWith("{/*", pos)) break;
    const end = source.indexOf("*/}", pos + 3);
    pos = end === -1 ? source.length : end + 3;
  }
  return pos;
}

function checkOneBadgePlacement(opts: {
  readonly source: string;
  readonly closeEnd: number;
  readonly badgeLocals: ReadonlySet<string>;
  readonly pageLocals: ReadonlySet<string>;
  readonly add: AddFinding;
}): void {
  const { source, closeEnd, badgeLocals, pageLocals, add } = opts;
  const pos = skipWsAndJsxComments(source, closeEnd);
  const nextTag = /^<([A-Za-z][\w$]*)[\s/>]/.exec(source.slice(pos))?.[1];
  if (nextTag && badgeLocals.has(nextTag)) {
    add(
      "ui-badge-strip",
      "Avoid stacking consecutive <Badge> pill strips (use plain metadata text, <Metric>, or a single meaningful status indicator instead).",
    );
    return;
  }
  const wrap = /^<\/(?:div|span|header|p|section)\s*>\s*/i.exec(
    source.slice(pos),
  );
  const afterTag = /^<([A-Za-z][\w$]*)[\s/>]/.exec(
    source.slice(wrap ? pos + wrap[0].length : pos),
  )?.[1];
  if (
    afterTag === "h1" ||
    afterTag === "h2" ||
    (afterTag !== undefined && pageLocals.has(afterTag))
  ) {
    add(
      "ui-badge-above-heading",
      'Avoid placing decorative <Badge> pills directly above a page or section heading (use <Page subtitle="..."> or lead prose instead).',
    );
  }
}

export function checkStackedBadgeErrors(opts: {
  readonly source: string;
  readonly tags: readonly ParsedTag[];
  readonly imports: ReadonlyMap<string, string>;
  readonly add: AddFinding;
}): void {
  const { source, tags, imports, add } = opts;
  const badgeLocals = new Set<string>();
  const pageLocals = new Set<string>();
  for (const [local, canonical] of imports) {
    if (canonical === "Badge") badgeLocals.add(local);
    if (canonical === "Page") pageLocals.add(local);
  }
  if (badgeLocals.size === 0) return;
  for (const tag of tags) {
    if (tag.canonical === "Badge") {
      checkOneBadgePlacement({
        source,
        closeEnd: tag.closeEnd,
        badgeLocals,
        pageLocals,
        add,
      });
    }
  }
}
