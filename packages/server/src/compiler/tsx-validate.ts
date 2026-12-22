/**
 * Publish-time validation for compiled TSX modules: ensures every runtime
 * import from "@/ui" or "@pair-mcp/sdk" matches a real value export of
 * @ryansaxe/pair-ui and that the module exports a renderable React component.
 */

const UI_EXPORT_NAMES = [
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

export const UI_VALUE_EXPORTS: ReadonlySet<string> = new Set(UI_EXPORT_NAMES);

const RADIX_EXPORT_NAMES = [
  "Accordion",
  "Dialog",
  "Popover",
  "Select",
  "Slider",
  "Switch",
  "Tooltip",
] as const;

export const RADIX_VALUE_EXPORTS: ReadonlySet<string> = new Set(
  RADIX_EXPORT_NAMES,
);

const UI_COMPONENT_EXPORTS: ReadonlySet<string> = new Set(
  UI_EXPORT_NAMES.filter((name) => /^[A-Z]/.test(name)),
);

const JSX_RUNTIME_SPECIFIERS: ReadonlySet<string> = new Set([
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
]);

const JSX_RUNTIME_EXPORTS: ReadonlySet<string> = new Set([
  "jsx",
  "jsxs",
  "jsxDEV",
]);

const UI_EXPORTS_SUMMARY = UI_EXPORT_NAMES.join(", ");
const RADIX_EXPORTS_SUMMARY = RADIX_EXPORT_NAMES.join(", ");

const ARTIFACT_RENDERABLE_EXPORTS: ReadonlySet<string> = new Set([
  "default",
  "Artifact",
  "App",
]);

const REPLY_RENDERABLE_EXPORTS: ReadonlySet<string> = new Set([
  "default",
  "Reply",
  "Artifact",
  "App",
]);

const UI_MODULE_SPECIFIERS: ReadonlySet<string> = new Set([
  "@/ui",
  "@ryansaxe/pair-ui",
  "@pair-mcp/sdk",
]);

const RADIX_MODULE_SPECIFIERS: ReadonlySet<string> = new Set([
  "@/ui/radix",
  "@ryansaxe/pair-ui/radix",
]);

function hasModuleSuffix(
  trimmed: string,
  keywordLen: number,
  specifiers: ReadonlySet<string>,
): number {
  const quote = trimmed.at(-1);
  if (quote !== '"' && quote !== "'") return -1;
  const specStart = trimmed.lastIndexOf(quote, trimmed.length - 2);
  if (specStart <= keywordLen) return -1;
  return specifiers.has(trimmed.slice(specStart + 1, -1)) ? specStart : -1;
}

function extractModuleClause(
  statement: string,
  specifiers: ReadonlySet<string>,
): string | null {
  const trimmed = statement.trim().replace(/;$/, "").trimEnd();
  if (!/^(?:import|export)[\s{*]/.test(trimmed)) return null;
  const specStart = hasModuleSuffix(trimmed, 6, specifiers);
  if (specStart === -1) return null;
  const beforeSpec = trimmed.slice(6, specStart).trimEnd();
  if (!beforeSpec.endsWith("from")) return null;
  const beforeFrom = beforeSpec.slice(0, -4);
  if (!/[\s}]$/.test(beforeFrom)) return null;
  const clause = beforeFrom.trim();
  return clause.length > 0 ? clause : null;
}

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function skipLineComment(code: string, start: number): number {
  const nl = code.indexOf("\n", start + 2);
  return nl === -1 ? code.length : nl + 1;
}

function skipBlockComment(code: string, start: number): number {
  const end = code.indexOf("*/", start + 2);
  return end === -1 ? code.length : end + 2;
}

function skipQuotedString(code: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < code.length) {
    const ch = code[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return code.length;
}

function skipTemplateLiteral(code: string, start: number): number {
  let i = start + 1;
  while (i < code.length) {
    const ch = code[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") return i + 1;
    if (ch === "$" && code[i + 1] === "{") {
      i = skipTemplateExpression(code, i + 2);
      continue;
    }
    i += 1;
  }
  return code.length;
}

function skipTokenAt(code: string, i: number): number | null {
  const ch = code[i];
  const next = code[i + 1];
  if (ch === "/" && next === "/") return skipLineComment(code, i);
  if (ch === "/" && next === "*") return skipBlockComment(code, i);
  if (ch === "'" || ch === '"') return skipQuotedString(code, i, ch);
  if (ch === "`") return skipTemplateLiteral(code, i);
  return null;
}

function skipTemplateExpression(code: string, start: number): number {
  let i = start;
  let depth = 1;
  while (i < code.length && depth > 0) {
    const skipped = skipTokenAt(code, i);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    if (code[i] === "{") depth += 1;
    else if (code[i] === "}") depth -= 1;
    i += 1;
  }
  return i;
}

function matchesKeywordAt(
  code: string,
  pos: number,
  keyword: "import" | "export",
): boolean {
  if (!code.startsWith(keyword, pos)) return false;
  const prev = code[pos - 1];
  if (isIdentChar(prev) || prev === ".") return false;
  const after = code[pos + keyword.length];
  return (
    after === " " ||
    after === "\t" ||
    after === "\n" ||
    after === "{" ||
    after === "*"
  );
}

function readTopLevelStatementEnd(code: string, start: number): number {
  let i = start;
  let braceDepth = 0;
  while (i < code.length) {
    const skipped = skipTokenAt(code, i);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    const ch = code[i];
    if (ch === "{") braceDepth += 1;
    else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
    else if (ch === ";" && braceDepth === 0) return i + 1;
    i += 1;
  }
  return code.length;
}

function extractTopLevelModuleStatements(code: string): string[] {
  const mapIdx = code.lastIndexOf("\n//# sourceMappingURL=");
  const body = mapIdx === -1 ? code : code.slice(0, mapIdx);
  const statements: string[] = [];
  let i = 0;
  let braceDepth = 0;

  while (i < body.length) {
    const skipped = skipTokenAt(body, i);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    if (
      braceDepth === 0 &&
      (matchesKeywordAt(body, i, "import") ||
        matchesKeywordAt(body, i, "export"))
    ) {
      const end = readTopLevelStatementEnd(body, i);
      statements.push(body.slice(i, end).trim());
      i = end;
      continue;
    }
    const ch = body[i];
    if (ch === "{") braceDepth += 1;
    else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
    i += 1;
  }
  return statements;
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseNamedBindings(block: string): string[] {
  const names: string[] = [];
  for (const part of block.split(",")) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const asMatch = /^(.+?)\s+as\s+.+$/i.exec(trimmed);
    const rawName = asMatch ? (asMatch[1] ?? "") : trimmed;
    const cleaned = stripQuotes(rawName);
    if (cleaned.length > 0) names.push(cleaned);
  }
  return names;
}

function extractModuleImportedNames(
  statement: string,
  specifiers: ReadonlySet<string>,
): string[] {
  const clause = extractModuleClause(statement, specifiers);
  if (!clause) return [];
  if (clause.startsWith("*")) return [];
  const names: string[] = [];
  const braceStart = clause.indexOf("{");
  const braceEnd = clause.lastIndexOf("}");
  const beforeBrace = (braceStart === -1 ? clause : clause.slice(0, braceStart))
    .replace(/,\s*$/, "")
    .trim();
  if (beforeBrace.length > 0 && !beforeBrace.startsWith("*")) {
    names.push("default");
  }
  if (braceStart !== -1 && braceEnd > braceStart) {
    names.push(...parseNamedBindings(clause.slice(braceStart + 1, braceEnd)));
  }
  return names;
}

function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, idx) => idx);
  const curr = Array.from({ length: b.length + 1 }, () => 0);
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (curr[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + cost,
      );
    }
    for (let j = 0; j <= b.length; j += 1) {
      prev[j] = curr[j] ?? 0;
    }
  }
  return prev[b.length] ?? 0;
}

function suggestExport(
  invalid: string,
  validNames: readonly string[],
): string | null {
  const lower = invalid.toLowerCase();
  const exactCase = validNames.find((name) => name.toLowerCase() === lower);
  if (exactCase) return exactCase;
  if (lower.length >= 3) {
    const prefix = validNames.find((name) =>
      name.toLowerCase().startsWith(lower),
    );
    if (prefix) return prefix;
  }
  let best: string | null = null;
  let bestDist = Math.max(2, Math.floor(invalid.length / 3)) + 1;
  for (const candidate of validNames) {
    const dist = editDistance(lower, candidate.toLowerCase());
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

function formatInvalidModuleImport(options: {
  readonly name: string;
  readonly moduleLabel: string;
  readonly exampleImport: string;
  readonly validNames: readonly string[];
}): string {
  if (options.name === "default") {
    return `"default" (${options.moduleLabel} has no default export; use named imports like \`${options.exampleImport}\`)`;
  }
  const suggestion = suggestExport(options.name, options.validNames);
  return suggestion
    ? `"${options.name}" (did you mean "${suggestion}"?)`
    : `"${options.name}"`;
}

function validateModuleImports(options: {
  readonly statements: readonly string[];
  readonly specifiers: ReadonlySet<string>;
  readonly validSet: ReadonlySet<string>;
  readonly validNames: readonly string[];
  readonly summary: string;
  readonly moduleLabel: string;
  readonly exampleImport: string;
}): void {
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const stmt of options.statements) {
    for (const name of extractModuleImportedNames(stmt, options.specifiers)) {
      if (options.validSet.has(name) || seen.has(name)) continue;
      seen.add(name);
      invalid.push(name);
    }
  }
  if (invalid.length === 0) return;
  const label = invalid.length === 1 ? "import" : "imports";
  const details = invalid
    .map((name) =>
      formatInvalidModuleImport({
        name,
        moduleLabel: options.moduleLabel,
        exampleImport: options.exampleImport,
        validNames: options.validNames,
      }),
    )
    .join(", ");
  throw new Error(
    `Invalid ${options.moduleLabel} ${label}: ${details}. Valid ${options.moduleLabel} exports: ${options.summary}.`,
  );
}

const DISALLOWED_PAIR_IGNORE_PATTERNS = [
  /["']data-pair-ignore["']\s*:/,
  /\.setAttribute\s*\(\s*["']data-pair-ignore["']/,
  /\.dataset\s*(?:\.\s*pairIgnore\b|\[\s*["']pairIgnore["']\s*\])/,
];

export function validateCompiledTsxDisallowedAttrs(code: string): void {
  const mapIdx = code.lastIndexOf("\n//# sourceMappingURL=");
  const body = mapIdx === -1 ? code : code.slice(0, mapIdx);
  for (const pattern of DISALLOWED_PAIR_IGNORE_PATTERNS) {
    if (pattern.test(body)) {
      throw new Error(
        'Disallowed attribute "data-pair-ignore" in author TSX: author artifacts must remain reviewable and annotatable. Remove data-pair-ignore from your component.',
      );
    }
  }
}

export function validateCompiledTsxUiImports(code: string): void {
  const statements = extractTopLevelModuleStatements(code);
  validateModuleImports({
    statements,
    specifiers: UI_MODULE_SPECIFIERS,
    validSet: UI_VALUE_EXPORTS,
    validNames: UI_EXPORT_NAMES,
    summary: UI_EXPORTS_SUMMARY,
    moduleLabel: "@/ui",
    exampleImport: 'import { Page, Section } from "@/ui"',
  });
  validateModuleImports({
    statements,
    specifiers: RADIX_MODULE_SPECIFIERS,
    validSet: RADIX_VALUE_EXPORTS,
    validNames: RADIX_EXPORT_NAMES,
    summary: RADIX_EXPORTS_SUMMARY,
    moduleLabel: "@/ui/radix",
    exampleImport: 'import { Dialog, Select } from "@/ui/radix"',
  });
}

export function validateCompiledTsxEntryExport(
  exports: readonly string[],
  kind: "artifact" | "reply" = "artifact",
): void {
  const allowed =
    kind === "reply" ? REPLY_RENDERABLE_EXPORTS : ARTIFACT_RENDERABLE_EXPORTS;
  if (exports.some((name) => allowed.has(name))) return;
  const expected =
    kind === "reply"
      ? "default, Reply, Artifact, or App"
      : "default, Artifact, or App";
  throw new Error(
    `TSX module must export a renderable React component (${expected}).`,
  );
}

interface ParsedImportInfo {
  readonly specifier: string;
  readonly localNames: readonly string[];
  readonly namedPairs: ReadonlyArray<
    readonly [imported: string, local: string]
  >;
}

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const OPEN_BRACKETS = new Set(["(", "{", "["]);
const CLOSE_BRACKETS = new Set([")", "}", "]"]);
const PATTERN_PUNCT = new Set([",", ".", "{", "}", "[", "]"]);

function parseImportHeadBinding(head: string): string | null {
  const nsMatch = /^\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(head);
  if (nsMatch?.[1]) return nsMatch[1];
  return IDENT_RE.test(head) ? head : null;
}

function parseNamedImportPart(
  part: string,
): readonly [imported: string, local: string] | null {
  const item = part.trim();
  if (item.length === 0) return null;
  const asMatch = /^(.+?)\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/i.exec(item);
  if (asMatch?.[1] && asMatch[2]) {
    return [stripQuotes(asMatch[1]), asMatch[2]];
  }
  const cleaned = stripQuotes(item);
  return cleaned.length > 0 ? [cleaned, cleaned] : null;
}

function extractImportSpecAndClause(
  statement: string,
): { specifier: string; clause: string } | null {
  const trimmed = statement.trim().replace(/;$/, "").trimEnd();
  if (!/^import[\s{*]/.test(trimmed)) return null;
  const quote = trimmed.at(-1);
  if (quote !== '"' && quote !== "'") return null;
  const specStart = trimmed.lastIndexOf(quote, trimmed.length - 2);
  if (specStart <= 6) return null;
  const beforeSpec = trimmed.slice(6, specStart).trimEnd();
  if (!beforeSpec.endsWith("from")) return null;
  const clause = beforeSpec.slice(0, -4).trim();
  return clause.length > 0
    ? { specifier: trimmed.slice(specStart + 1, -1), clause }
    : null;
}

function parseImportStatement(statement: string): ParsedImportInfo | null {
  const parts = extractImportSpecAndClause(statement);
  if (!parts) return null;
  const { specifier, clause } = parts;
  const localNames: string[] = [];
  const namedPairs: Array<readonly [string, string]> = [];
  const braceStart = clause.indexOf("{");
  const braceEnd = clause.lastIndexOf("}");
  const head = (braceStart === -1 ? clause : clause.slice(0, braceStart))
    .replace(/,\s*$/, "")
    .trim();
  const headBinding = parseImportHeadBinding(head);
  if (headBinding) localNames.push(headBinding);

  if (braceStart !== -1 && braceEnd > braceStart) {
    for (const part of clause.slice(braceStart + 1, braceEnd).split(",")) {
      const pair = parseNamedImportPart(part);
      if (!pair) continue;
      localNames.push(pair[1]);
      namedPairs.push(pair);
    }
  }
  return { specifier, localNames, namedPairs };
}

function stripSingleNonCodeToken(
  code: string,
  i: number,
  out: string[],
): number | null {
  const ch = code[i];
  const next = code[i + 1];
  if (ch === "/" && next === "/") {
    const end = skipLineComment(code, i);
    const hasNl = code[end - 1] === "\n";
    out.push(" ".repeat(end - i - (hasNl ? 1 : 0)));
    if (hasNl) out.push("\n");
    return end;
  }
  if (ch === "/" && next === "*") {
    const end = skipBlockComment(code, i);
    out.push(" ".repeat(end - i));
    return end;
  }
  if (ch === "'" || ch === '"') {
    const end = skipQuotedString(code, i, ch);
    out.push(" ".repeat(end - i));
    return end;
  }
  if (ch === "`") {
    return stripTemplateForCode(code, i, out);
  }
  return null;
}

function stripTemplateForCode(
  code: string,
  start: number,
  out: string[],
): number {
  let i = start + 1;
  out.push(" ");
  while (i < code.length) {
    const ch = code[i];
    if (ch === "\\") {
      out.push("  ");
      i += 2;
      continue;
    }
    if (ch === "`") {
      out.push(" ");
      return i + 1;
    }
    if (ch === "$" && code[i + 1] === "{") {
      out.push("  ");
      i = stripTemplateExprForCode(code, i + 2, out);
      continue;
    }
    out.push(ch === "\n" ? "\n" : " ");
    i += 1;
  }
  return code.length;
}

function stripTemplateExprForCode(
  code: string,
  start: number,
  out: string[],
): number {
  let i = start;
  let depth = 1;
  while (i < code.length && depth > 0) {
    const skipped = stripSingleNonCodeToken(code, i, out);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    const ch = code[i] ?? "";
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        out.push(" ");
        return i + 1;
      }
    }
    out.push(ch);
    i += 1;
  }
  return i;
}

function stripNonCodeTokens(code: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < code.length) {
    const skipped = stripSingleNonCodeToken(code, i, out);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    out.push(code[i] ?? "");
    i += 1;
  }
  return out.join("");
}

function collectUsedUiComponents(
  stripped: string,
  jsxRuntimeFns: ReadonlySet<string>,
): string[] {
  const used: string[] = [];
  const seen = new Set<string>();
  const fnAlternation = [...jsxRuntimeFns].join("|");
  const pattern = new RegExp(
    `(?<![A-Za-z0-9_$.])(?:${fnAlternation})\\s*\\(\\s*([A-Z][A-Za-z0-9_$]*)\\s*,`,
    "g",
  );
  for (const match of stripped.matchAll(pattern)) {
    const name = match[1];
    if (!name || !UI_COMPONENT_EXPORTS.has(name) || seen.has(name)) continue;
    seen.add(name);
    used.push(name);
  }
  return used;
}

function skipWhitespace(code: string, pos: number, end: number): number {
  let i = pos;
  while (i < end && /\s/.test(code[i] ?? "")) i += 1;
  return i;
}

function skipBalancedDefault(code: string, pos: number, end: number): number {
  let i = pos;
  let depth = 0;
  while (i < end) {
    const ch = code[i] ?? "";
    if (OPEN_BRACKETS.has(ch)) {
      depth += 1;
    } else if (CLOSE_BRACKETS.has(ch)) {
      if (depth === 0) return i;
      depth -= 1;
    } else if (depth === 0 && (ch === "," || ch === ";")) {
      return i;
    }
    i += 1;
  }
  return end;
}

function readIdentEnd(code: string, start: number, end: number): number {
  let i = start + 1;
  while (i < end && isIdentChar(code[i])) i += 1;
  return i;
}

function collectPatternBindings(slice: string, out: Set<string>): void {
  const end = slice.length;
  let i = 0;
  while (i < end) {
    i = skipWhitespace(slice, i, end);
    if (i >= end) break;
    const ch = slice[i] ?? "";
    if (PATTERN_PUNCT.has(ch)) {
      i += 1;
      continue;
    }
    if (ch === "=") {
      i = skipBalancedDefault(slice, i + 1, end);
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const identEnd = readIdentEnd(slice, i, end);
      const afterIdent = skipWhitespace(slice, identEnd, end);
      if (slice[afterIdent] === ":") {
        i = afterIdent + 1;
        continue;
      }
      out.add(slice.slice(i, identEnd));
      i = identEnd;
      continue;
    }
    i += 1;
  }
}

function findMatchingParen(code: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < code.length; i += 1) {
    if (code[i] === "(") depth += 1;
    else if (code[i] === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function isDeclaratorTerminator(code: string, idx: number): boolean {
  const ch = code[idx];
  return (
    ch === "=" ||
    ch === "," ||
    ch === ";" ||
    code.startsWith(" of ", idx) ||
    code.startsWith(" in ", idx)
  );
}

function readDeclaratorBindingEnd(code: string, start: number): number {
  let i = start;
  let depth = 0;
  while (i < code.length) {
    const ch = code[i] ?? "";
    if (OPEN_BRACKETS.has(ch)) depth += 1;
    else if (CLOSE_BRACKETS.has(ch)) {
      if (depth === 0) return i;
      depth -= 1;
    } else if (depth === 0 && isDeclaratorTerminator(code, i)) {
      return i;
    }
    i += 1;
  }
  return i;
}

function collectVarDeclarationBindings(
  stripped: string,
  out: Set<string>,
): void {
  const declRe = /(?<![A-Za-z0-9_$.])(?:var|let|const)\b/g;
  for (const match of stripped.matchAll(declRe)) {
    let i = match.index + match[0].length;
    while (i < stripped.length) {
      const bindingStart = skipWhitespace(stripped, i, stripped.length);
      const bindingEnd = readDeclaratorBindingEnd(stripped, bindingStart);
      collectPatternBindings(stripped.slice(bindingStart, bindingEnd), out);
      i =
        stripped[bindingEnd] === "="
          ? skipBalancedDefault(stripped, bindingEnd + 1, stripped.length)
          : bindingEnd;
      if (stripped[i] !== ",") break;
      i += 1;
    }
  }
}

function collectLocalDeclarations(stripped: string): Set<string> {
  const declared = new Set<string>();
  const directRe =
    /(?<![A-Za-z0-9_$.])(?:function\s*\*?|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/g;
  for (const match of stripped.matchAll(directRe)) {
    if (match[1]) declared.add(match[1]);
  }
  const arrowParamRe = /(?<![A-Za-z0-9_$.])([A-Za-z_$][A-Za-z0-9_$]*)\s*=>/g;
  for (const match of stripped.matchAll(arrowParamRe)) {
    if (match[1]) declared.add(match[1]);
  }
  collectVarDeclarationBindings(stripped, declared);

  for (let i = 0; i < stripped.length; i += 1) {
    if (stripped[i] !== "(") continue;
    const closeIdx = findMatchingParen(stripped, i);
    if (closeIdx === -1) continue;
    const nextIdx = skipWhitespace(stripped, closeIdx + 1, stripped.length);
    if (stripped[nextIdx] === "{" || stripped.startsWith("=>", nextIdx)) {
      collectPatternBindings(stripped.slice(i + 1, closeIdx), declared);
    }
  }
  return declared;
}

function collectImportsAndJsxRuntime(body: string): {
  importedLocalNames: Set<string>;
  jsxRuntimeFns: Set<string>;
} {
  const importedLocalNames = new Set<string>();
  const jsxRuntimeFns = new Set<string>();
  for (const stmt of extractTopLevelModuleStatements(body)) {
    const parsed = parseImportStatement(stmt);
    if (!parsed) continue;
    for (const localName of parsed.localNames) {
      importedLocalNames.add(localName);
    }
    if (!JSX_RUNTIME_SPECIFIERS.has(parsed.specifier)) continue;
    for (const [imported, local] of parsed.namedPairs) {
      if (JSX_RUNTIME_EXPORTS.has(imported)) jsxRuntimeFns.add(local);
    }
  }
  return { importedLocalNames, jsxRuntimeFns };
}

export function validateCompiledTsxUnboundUiComponents(code: string): void {
  const mapIdx = code.lastIndexOf("\n//# sourceMappingURL=");
  const body = mapIdx === -1 ? code : code.slice(0, mapIdx);
  const { importedLocalNames, jsxRuntimeFns } =
    collectImportsAndJsxRuntime(body);
  if (jsxRuntimeFns.size === 0) return;

  const stripped = stripNonCodeTokens(body);
  const usedUiComponents = collectUsedUiComponents(stripped, jsxRuntimeFns);
  if (usedUiComponents.length === 0) return;

  const localDeclarations = collectLocalDeclarations(stripped);
  const unbound = usedUiComponents.filter(
    (name) => !importedLocalNames.has(name) && !localDeclarations.has(name),
  );
  if (unbound.length === 0) return;

  if (unbound.length === 1) {
    const name = unbound[0] ?? "";
    throw new Error(
      `Unbound UI component <${name}>: add import { ${name} } from "@/ui".`,
    );
  }
  const tags = unbound.map((name) => `<${name}>`).join(", ");
  throw new Error(
    `Unbound UI components ${tags}: add import { ${unbound.join(", ")} } from "@/ui".`,
  );
}
