/**
 * Single-pass compiled bundle validator: disallowed attributes, @/ui and
 * @/ui/radix named export verification, unbound UI component checks, and
 * renderable entry export verification.
 */
import { checkUnboundUiComponents } from "./tsx-bundle-bindings.ts";
import type { ModuleStmtInfo } from "./tsx-bundle-bindings.ts";
import {
  isIdentChar,
  readQuotedSpan,
  scanTemplateLiteral,
  skipJsComment,
  skipJsTokenAt,
} from "./tsx-lex.ts";
import {
  RADIX_EXPORT_NAMES,
  RADIX_MODULE_SPECIFIERS,
  RADIX_VALUE_EXPORTS,
  UI_EXPORT_NAMES,
  UI_MODULE_SPECIFIERS,
  UI_VALUE_EXPORTS,
} from "./tsx-ui-manifest.ts";

const ARTIFACT_EXPORTS = new Set(["default", "Artifact", "App"]);
const REPLY_EXPORTS = new Set(["default", "Reply", "Artifact", "App"]);
const DISALLOWED_PAIR_IGNORE_PATTERNS = [
  /["']data-pair-ignore["']\s*:/,
  /\.setAttribute\s*\(\s*["']data-pair-ignore["']/,
  /\.dataset\s*(?:\.\s*pairIgnore\b|\[\s*["']pairIgnore["']\s*\])/,
];

function stripQuotes(raw: string): string {
  const t = raw.trim();
  return t.length >= 2 &&
    ((t.startsWith('"') && t.endsWith('"')) ||
      (t.startsWith("'") && t.endsWith("'")))
    ? t.slice(1, -1)
    : t;
}

function parseModuleHeader(statement: string): {
  readonly kind: "import" | "export";
  readonly clause: string;
  readonly specifier: string;
} | null {
  const trimmed = statement.trim().replace(/;$/, "").trimEnd();
  let kind: "import" | "export" | null = null;
  if (/^import[\s{*]/.test(trimmed)) kind = "import";
  else if (/^export[\s{*]/.test(trimmed)) kind = "export";
  if (!kind) return null;
  const quote = trimmed.at(-1);
  if (quote !== '"' && quote !== "'") return null;
  const specStart = trimmed.lastIndexOf(quote, trimmed.length - 2);
  if (specStart <= 6) return null;
  const beforeSpec = trimmed.slice(6, specStart).trimEnd();
  if (!beforeSpec.endsWith("from")) return null;
  const clause = beforeSpec.slice(0, -4).trim();
  return clause
    ? { kind, clause, specifier: trimmed.slice(specStart + 1, -1) }
    : null;
}

function parseNamedBindingsBlock(
  block: string,
  out: {
    importedNames: string[];
    localNames: string[];
    namedPairs: Array<readonly [string, string]>;
  },
): void {
  for (const part of block.split(",")) {
    const item = part.trim();
    if (!item) continue;
    const asMatch = /^(.+?)\s+as\s+([A-Za-z_$][\w$]*)$/i.exec(item);
    const imported = stripQuotes(asMatch?.[1] ?? item);
    const local = asMatch?.[2] ?? imported;
    if (!imported) continue;
    out.importedNames.push(imported);
    out.localNames.push(local);
    out.namedPairs.push([imported, local]);
  }
}

function parseModuleStatement(statement: string): ModuleStmtInfo | null {
  const header = parseModuleHeader(statement);
  if (!header) return null;
  const out: {
    importedNames: string[];
    localNames: string[];
    namedPairs: Array<readonly [string, string]>;
  } = { importedNames: [], localNames: [], namedPairs: [] };
  const braceStart = header.clause.indexOf("{");
  const braceEnd = header.clause.lastIndexOf("}");
  const head = (
    braceStart === -1 ? header.clause : header.clause.slice(0, braceStart)
  )
    .replace(/,\s*$/, "")
    .trim();
  const ns = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(head);
  if (ns?.[1]) {
    out.localNames.push(ns[1]);
  } else if (head.length > 0 && !head.startsWith("*")) {
    out.importedNames.push("default");
    if (/^[A-Za-z_$][\w$]*$/.test(head)) out.localNames.push(head);
  }
  if (braceStart !== -1 && braceEnd > braceStart) {
    parseNamedBindingsBlock(header.clause.slice(braceStart + 1, braceEnd), out);
  }
  return { kind: header.kind, specifier: header.specifier, ...out };
}

function isTopLevelModuleStart(body: string, i: number): boolean {
  if (isIdentChar(body[i - 1]) || body[i - 1] === ".") return false;
  if (!body.startsWith("import", i) && !body.startsWith("export", i)) {
    return false;
  }
  return /[\s{*]/.test(body[i + 6] ?? "");
}

function readStatementEnd(code: string, start: number): number {
  let i = start;
  let depth = 0;
  while (i < code.length) {
    const skipped = skipJsTokenAt(code, i);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    if (code[i] === "{") depth += 1;
    else if (code[i] === "}" && depth > 0) depth -= 1;
    else if (code[i] === ";" && depth === 0) return i + 1;
    i += 1;
  }
  return code.length;
}

function stripOneToken(body: string, i: number, out: string[]): number | null {
  const commentEnd = skipJsComment(body, i);
  if (commentEnd !== null) {
    out.push(" ".repeat(commentEnd - i));
    return commentEnd;
  }
  const ch = body[i];
  if (ch === "'" || ch === '"') {
    const end = readQuotedSpan(body, i, ch).end;
    out.push(" ".repeat(end - i));
    return end;
  }
  if (ch === "`") {
    out.push(" ");
    const end = scanTemplateLiteral(body, i, {
      onExpr: (inner) =>
        out.push("  ", stripNonCodeAndCollectStatements(inner).stripped, " "),
    });
    out.push(" ");
    return end;
  }
  return null;
}

function stripNonCodeAndCollectStatements(body: string): {
  readonly statements: ModuleStmtInfo[];
  readonly stripped: string;
} {
  const statements: ModuleStmtInfo[] = [];
  const out: string[] = [];
  let i = 0;
  let braceDepth = 0;

  while (i < body.length) {
    const tokenEnd = stripOneToken(body, i, out);
    if (tokenEnd !== null) {
      i = tokenEnd;
      continue;
    }
    if (braceDepth === 0 && isTopLevelModuleStart(body, i)) {
      const end = readStatementEnd(body, i);
      const parsed = parseModuleStatement(body.slice(i, end));
      if (parsed) statements.push(parsed);
      out.push(" ".repeat(end - i));
      i = end;
      continue;
    }
    const ch = body[i] ?? "";
    if (ch === "{") braceDepth += 1;
    else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
    out.push(ch);
    i += 1;
  }
  return { statements, stripped: out.join("") };
}

function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, idx) => idx);
  const curr = Array.from({ length: b.length + 1 }, () => 0);
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      curr[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (curr[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j] ?? 0;
  }
  return prev[b.length] ?? 0;
}

function suggestExport(
  invalid: string,
  validNames: readonly string[],
): string | null {
  const lower = invalid.toLowerCase();
  const exact = validNames.find((n) => n.toLowerCase() === lower);
  if (exact) return exact;
  if (lower.length >= 3) {
    const prefix = validNames.find((n) => n.toLowerCase().startsWith(lower));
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

function validateModuleExports(opts: {
  readonly statements: readonly ModuleStmtInfo[];
  readonly specifiers: ReadonlySet<string>;
  readonly validSet: ReadonlySet<string>;
  readonly validNames: readonly string[];
  readonly moduleLabel: string;
  readonly exampleImport: string;
}): void {
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const stmt of opts.statements) {
    if (!opts.specifiers.has(stmt.specifier)) continue;
    for (const name of stmt.importedNames) {
      if (opts.validSet.has(name) || seen.has(name)) continue;
      seen.add(name);
      invalid.push(name);
    }
  }
  if (invalid.length === 0) return;
  const label = invalid.length === 1 ? "import" : "imports";
  const details = invalid
    .map((name) => {
      if (name === "default") {
        return `"default" (${opts.moduleLabel} has no default export; use named imports like \`${opts.exampleImport}\`)`;
      }
      const suggestion = suggestExport(name, opts.validNames);
      return suggestion
        ? `"${name}" (did you mean "${suggestion}"?)`
        : `"${name}"`;
    })
    .join(", ");
  throw new Error(
    `Invalid ${opts.moduleLabel} ${label}: ${details}. Valid ${opts.moduleLabel} exports: ${opts.validNames.join(", ")}.`,
  );
}

export function validateCompiledBundle(input: {
  readonly code: string;
  readonly exports: readonly string[];
  readonly kind: "artifact" | "reply";
}): void {
  const mapIdx = input.code.lastIndexOf("\n//# sourceMappingURL=");
  const body = mapIdx === -1 ? input.code : input.code.slice(0, mapIdx);

  if (DISALLOWED_PAIR_IGNORE_PATTERNS.some((re) => re.test(body))) {
    throw new Error(
      'Disallowed attribute "data-pair-ignore" in author TSX: author artifacts must remain reviewable and annotatable. Remove data-pair-ignore from your component.',
    );
  }

  const { statements, stripped } = stripNonCodeAndCollectStatements(body);
  validateModuleExports({
    statements,
    specifiers: UI_MODULE_SPECIFIERS,
    validSet: UI_VALUE_EXPORTS,
    validNames: UI_EXPORT_NAMES,
    moduleLabel: "@/ui",
    exampleImport: 'import { Page, Section } from "@/ui"',
  });
  validateModuleExports({
    statements,
    specifiers: RADIX_MODULE_SPECIFIERS,
    validSet: RADIX_VALUE_EXPORTS,
    validNames: RADIX_EXPORT_NAMES,
    moduleLabel: "@/ui/radix",
    exampleImport: 'import { Dialog, Select } from "@/ui/radix"',
  });
  checkUnboundUiComponents(statements, stripped);

  const allowedExports =
    input.kind === "reply" ? REPLY_EXPORTS : ARTIFACT_EXPORTS;
  if (!input.exports.some((name) => allowedExports.has(name))) {
    const expected =
      input.kind === "reply"
        ? "default, Reply, Artifact, or App"
        : "default, Artifact, or App";
    throw new Error(
      `TSX module must export a renderable React component (${expected}).`,
    );
  }
}
