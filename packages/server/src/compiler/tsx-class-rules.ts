/**
 * Tailwind contrast/unmapped token checks and stacked <Badge> placement guards.
 */
import type { AddFinding, ParsedTag } from "./tsx-ui-manifest.ts";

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

function stripVariantAndOpacity(rawToken: string): {
  readonly base: string;
  readonly hasDarkVariant: boolean;
} {
  const parts = rawToken.split(":");
  const utility = parts.at(-1) ?? rawToken;
  const slash = utility.indexOf("/");
  return {
    base: slash === -1 ? utility : utility.slice(0, slash),
    hasDarkVariant: parts.slice(0, -1).includes("dark"),
  };
}

interface ClassWarningHit {
  readonly token: string;
  readonly format: (tok: string, count: number) => string;
  count: number;
}

function countFmt(n: number): string {
  return n > 1 ? ` (${n}x)` : "";
}

interface ClassFindingMatch {
  readonly severity: "error" | "warning";
  readonly key: string;
  readonly token: string;
  readonly format: (t: string, n: number) => string;
}

function matchClassTokenFinding(
  rawToken: string,
  dark: { readonly hasDarkBg: boolean; readonly hasDarkText: boolean },
): ClassFindingMatch | null {
  const { base, hasDarkVariant } = stripVariantAndOpacity(rawToken);
  const surfaceHint = SURFACE_TEXT_SUGGESTIONS[base];
  if (surfaceHint) {
    return {
      severity: "warning",
      key: `surface-text:${base}`,
      token: base,
      format: (t, n) =>
        `Class "${t}"${countFmt(n)} paints a surface wash token as text color (very low contrast). Use "${surfaceHint}" instead.`,
    };
  }
  if (TEXT_BG_TOKENS.has(base)) {
    return {
      severity: "warning",
      key: `text-bg:${base}`,
      token: base,
      format: (t, n) =>
        `Class "${t}"${countFmt(n)} uses a text ink token as a background fill. Use a surface token such as "bg-card", "bg-muted", or "bg-secondary".`,
    };
  }
  const unmappedHint = UNMAPPED_TOKEN_SUGGESTIONS[base];
  if (unmappedHint) {
    return {
      severity: "error",
      key: `unmapped:${base}`,
      token: base,
      format: (t, n) =>
        `Class "${t}"${countFmt(n)} is not a mapped @/ui Tailwind color token and emits no CSS. Use "${unmappedHint}" instead.`,
    };
  }
  const paired =
    (base.startsWith("bg-") && dark.hasDarkBg) ||
    (base.startsWith("text-") && dark.hasDarkText);
  if (!hasDarkVariant && !paired && FIXED_COLOR_RE.test(base)) {
    return {
      severity: "warning",
      key: `fixed-color:${base}`,
      token: base,
      format: (t, n) =>
        `Class "${t}"${countFmt(n)} hardcodes a fixed light/dark color without a paired "dark:" variant in the same className. Prefer theme tokens ("bg-card", "bg-muted", "text-foreground") or pair with "dark:...".`,
    };
  }
  return null;
}

function recordClassHit(
  hits: Map<string, ClassWarningHit>,
  match: ClassFindingMatch,
): void {
  const existing = hits.get(match.key);
  if (existing) {
    existing.count += 1;
  } else {
    hits.set(match.key, { token: match.token, format: match.format, count: 1 });
  }
}

export function collectClassNameFindings(
  groups: readonly (readonly string[])[],
): { readonly errors: string[]; readonly warnings: string[] } {
  const errorHits = new Map<string, ClassWarningHit>();
  const warningHits = new Map<string, ClassWarningHit>();
  for (const literals of groups) {
    const tokens = literals.join(" ").split(/\s+/).filter(Boolean);
    const parsed = tokens.map(stripVariantAndOpacity);
    const dark = {
      hasDarkBg: parsed.some(
        (p) => p.hasDarkVariant && p.base.startsWith("bg-"),
      ),
      hasDarkText: parsed.some(
        (p) => p.hasDarkVariant && p.base.startsWith("text-"),
      ),
    };
    for (const rawToken of tokens) {
      const m = matchClassTokenFinding(rawToken, dark);
      if (!m) continue;
      recordClassHit(m.severity === "error" ? errorHits : warningHits, m);
    }
  }
  return {
    errors: [...errorHits.values()].map((h) => h.format(h.token, h.count)),
    warnings: [...warningHits.values()].map((h) => h.format(h.token, h.count)),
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

function nextJsxTagName(source: string, pos: number): string | undefined {
  return /^<([A-Za-z][\w$]*)[\s/>]/.exec(source.slice(pos))?.[1];
}

function checkBadgeTagPlacement(opts: {
  readonly source: string;
  readonly closeEnd: number;
  readonly badgeLocals: ReadonlySet<string>;
  readonly pageLocals: ReadonlySet<string>;
  readonly add: AddFinding;
}): void {
  const { source, closeEnd, badgeLocals, pageLocals, add } = opts;
  const nextPos = skipWsAndJsxComments(source, closeEnd);
  const nextTag = nextJsxTagName(source, nextPos);
  if (nextTag && badgeLocals.has(nextTag)) {
    add(
      "ui-badge-strip",
      "Avoid stacking consecutive <Badge> pill strips (use plain metadata text, <Metric>, or a single meaningful status indicator instead).",
    );
    return;
  }
  const wrap = /^<\/(?:div|span|header|p|section)\s*>\s*/i.exec(
    source.slice(nextPos),
  );
  const afterTag = nextJsxTagName(
    source,
    wrap ? nextPos + wrap[0].length : nextPos,
  );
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
      checkBadgeTagPlacement({
        source,
        closeEnd: tag.closeEnd,
        badgeLocals,
        pageLocals,
        add,
      });
    }
  }
}
