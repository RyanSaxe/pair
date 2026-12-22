/**
 * Non-blocking publish-time authoring warnings for TSX artifacts and collection
 * pages. Scans JSX `className` values for high-signal Tailwind / @/ui contrast
 * and theme footguns (such as `text-muted` instead of `text-muted-foreground`,
 * `bg-foreground`, unmapped tokens like `bg-surface`, and unpaired fixed colors
 * like `bg-white` / `text-black` without a `dark:` variant).
 */

import { collectUiPropWarnings } from "./tsx-ui-prop-warnings.ts";

interface WarningRule {
  readonly key: string;
  readonly message: (token: string, count: number) => string;
}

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

const CLASS_ATTR_NAMES = ["wrapperClassName", "className"] as const;

function formatCount(count: number): string {
  return count > 1 ? ` (${count}x)` : "";
}

function stripVariantAndOpacity(rawToken: string): {
  readonly base: string;
  readonly hasDarkVariant: boolean;
} {
  const parts = rawToken.split(":");
  const hasDarkVariant = parts.slice(0, -1).includes("dark");
  const utility = parts.at(-1) ?? rawToken;
  const slash = utility.indexOf("/");
  const base = slash === -1 ? utility : utility.slice(0, slash);
  return { base, hasDarkVariant };
}

function skipComment(source: string, i: number): number | null {
  const ch = source[i];
  const next = source[i + 1];
  if (ch === "/" && next === "/") {
    const nl = source.indexOf("\n", i + 2);
    return nl === -1 ? source.length : nl + 1;
  }
  if (ch === "/" && next === "*") {
    const end = source.indexOf("*/", i + 2);
    return end === -1 ? source.length : end + 2;
  }
  return null;
}

function readQuoted(
  source: string,
  start: number,
  quote: string,
): { readonly text: string; readonly end: number } {
  let i = start + 1;
  let text = "";
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      text += source[i + 1] ?? "";
      i += 2;
      continue;
    }
    if (ch === quote) return { text, end: i + 1 };
    text += ch;
    i += 1;
  }
  return { text, end: source.length };
}

function readTemplateLiteral(
  source: string,
  start: number,
): { readonly literals: string[]; readonly end: number } {
  const literals: string[] = [];
  let i = start + 1;
  let buf = "";
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      buf += source[i + 1] ?? "";
      i += 2;
      continue;
    }
    if (ch === "`") {
      literals.push(buf);
      return { literals, end: i + 1 };
    }
    if (ch === "$" && source[i + 1] === "{") {
      literals.push(buf);
      buf = "";
      const nested = readBracedExpression(source, i + 1);
      literals.push(...nested.literals);
      i = nested.end;
      continue;
    }
    buf += ch;
    i += 1;
  }
  literals.push(buf);
  return { literals, end: i };
}

function readBracedExpression(
  source: string,
  start: number,
): { readonly literals: string[]; readonly end: number } {
  const literals: string[] = [];
  let i = start + 1;
  let depth = 1;

  while (i < source.length && depth > 0) {
    const skipped = skipComment(source, i);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    const ch = source[i];
    if (ch === '"' || ch === "'") {
      const q = readQuoted(source, i, ch);
      literals.push(q.text);
      i = q.end;
      continue;
    }
    if (ch === "`") {
      const tmpl = readTemplateLiteral(source, i);
      literals.push(...tmpl.literals);
      i = tmpl.end;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    i += 1;
  }
  return { literals, end: i };
}

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function skipWhitespace(source: string, start: number): number {
  let i = start;
  while (i < source.length && /\s/.test(source[i] ?? "")) i += 1;
  return i;
}

function tryReadClassNameAttr(
  source: string,
  start: number,
): { readonly literals: string[]; readonly end: number } | null {
  if (isIdentChar(source[start - 1])) return null;
  const attrName = CLASS_ATTR_NAMES.find((name) =>
    source.startsWith(name, start),
  );
  if (!attrName) return null;
  const eqPos = skipWhitespace(source, start + attrName.length);
  if (source[eqPos] !== "=") return null;
  const valPos = skipWhitespace(source, eqPos + 1);
  const valStart = source[valPos];
  if (valStart === '"' || valStart === "'") {
    const q = readQuoted(source, valPos, valStart);
    return { literals: [q.text], end: q.end };
  }
  if (valStart === "{") {
    return readBracedExpression(source, valPos);
  }
  return null;
}

function extractClassNameGroups(source: string): string[][] {
  const groups: string[][] = [];
  let i = 0;

  while (i < source.length) {
    const skipped = skipComment(source, i);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = readQuoted(source, i, ch).end;
      continue;
    }
    const attr = tryReadClassNameAttr(source, i);
    if (attr) {
      if (attr.literals.length > 0) groups.push(attr.literals);
      i = attr.end;
      continue;
    }
    i += 1;
  }
  return groups;
}

interface DarkPairing {
  readonly hasDarkBg: boolean;
  readonly hasDarkText: boolean;
}

function hasPairedDarkColor(base: string, dark: DarkPairing): boolean {
  if (base.startsWith("bg-")) return dark.hasDarkBg;
  if (base.startsWith("text-")) return dark.hasDarkText;
  return false;
}

function matchWarningRule(
  rawToken: string,
  dark: DarkPairing,
): { readonly token: string; readonly rule: WarningRule } | null {
  const { base, hasDarkVariant } = stripVariantAndOpacity(rawToken);
  const surfaceHint = SURFACE_TEXT_SUGGESTIONS[base];
  if (surfaceHint) {
    return {
      token: base,
      rule: {
        key: `surface-text:${base}`,
        message: (tok, n) =>
          `Class "${tok}"${formatCount(n)} paints a surface wash token as text color (very low contrast). Use "${surfaceHint}" instead.`,
      },
    };
  }
  if (TEXT_BG_TOKENS.has(base)) {
    return {
      token: base,
      rule: {
        key: `text-bg:${base}`,
        message: (tok, n) =>
          `Class "${tok}"${formatCount(n)} uses a text ink token as a background fill. Use a surface token such as "bg-card", "bg-muted", or "bg-secondary".`,
      },
    };
  }
  const unmappedHint = UNMAPPED_TOKEN_SUGGESTIONS[base];
  if (unmappedHint) {
    return {
      token: base,
      rule: {
        key: `unmapped:${base}`,
        message: (tok, n) =>
          `Class "${tok}"${formatCount(n)} is not a mapped @/ui Tailwind color token and emits no CSS. Use "${unmappedHint}" instead.`,
      },
    };
  }
  if (
    !hasDarkVariant &&
    !hasPairedDarkColor(base, dark) &&
    FIXED_COLOR_RE.test(base)
  ) {
    return {
      token: base,
      rule: {
        key: `fixed-color:${base}`,
        message: (tok, n) =>
          `Class "${tok}"${formatCount(n)} hardcodes a fixed light/dark color without a paired "dark:" variant in the same className. Prefer theme tokens ("bg-card", "bg-muted", "text-foreground") or pair with "dark:...".`,
      },
    };
  }
  return null;
}

export function collectTsxAuthoringWarnings(source: string): string[] {
  const groups = extractClassNameGroups(source);
  const hits = new Map<
    string,
    { readonly token: string; readonly rule: WarningRule; count: number }
  >();

  for (const literals of groups) {
    const tokens = literals
      .join(" ")
      .split(/\s+/)
      .filter((t) => t.length > 0);
    const parsed = tokens.map((t) => stripVariantAndOpacity(t));
    const dark: DarkPairing = {
      hasDarkBg: parsed.some(
        (p) => p.hasDarkVariant && p.base.startsWith("bg-"),
      ),
      hasDarkText: parsed.some(
        (p) => p.hasDarkVariant && p.base.startsWith("text-"),
      ),
    };
    for (const rawToken of tokens) {
      const matched = matchWarningRule(rawToken, dark);
      if (!matched) continue;
      const existing = hits.get(matched.rule.key);
      if (existing) {
        existing.count += 1;
      } else {
        hits.set(matched.rule.key, {
          token: matched.token,
          rule: matched.rule,
          count: 1,
        });
      }
    }
  }

  return [
    ...[...hits.values()].map((entry) =>
      entry.rule.message(entry.token, entry.count),
    ),
    ...collectUiPropWarnings(source),
  ];
}
