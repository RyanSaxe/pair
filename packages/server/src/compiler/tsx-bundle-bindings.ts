/**
 * Local binding collector and unbound @/ui component checker for compiled
 * esbuild TSX bundles.
 */
import { isIdentChar, skipSpaces } from "./tsx-lex.ts";
import { UI_COMPONENT_EXPORTS } from "./tsx-ui-manifest.ts";

export interface ModuleStmtInfo {
  readonly kind: "import" | "export";
  readonly specifier: string;
  readonly importedNames: readonly string[];
  readonly localNames: readonly string[];
  readonly namedPairs: ReadonlyArray<readonly [string, string]>;
}

const JSX_RUNTIME_SPECIFIERS = new Set([
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
]);
const JSX_RUNTIME_EXPORTS = new Set(["jsx", "jsxs", "jsxDEV"]);
const OPEN_BRACKETS = new Set(["(", "{", "["]);
const CLOSE_BRACKETS = new Set([")", "}", "]"]);
const PATTERN_PUNCT = new Set([",", ".", "{", "}", "[", "]"]);

function isDeclStop(code: string, i: number, stopAtAssign: boolean): boolean {
  const ch = code[i];
  if (ch === "," || ch === ";") return true;
  if (!stopAtAssign) return false;
  return ch === "=" || code.startsWith(" of ", i) || code.startsWith(" in ", i);
}

function skipBalanced(
  code: string,
  pos: number,
  stopAtAssign: boolean,
): number {
  let i = pos;
  let depth = 0;
  while (i < code.length) {
    const ch = code[i] ?? "";
    if (OPEN_BRACKETS.has(ch)) depth += 1;
    else if (CLOSE_BRACKETS.has(ch)) {
      if (depth === 0) return i;
      depth -= 1;
    } else if (depth === 0 && isDeclStop(code, i, stopAtAssign)) {
      return i;
    }
    i += 1;
  }
  return i;
}

function collectPatternBindings(slice: string, out: Set<string>): void {
  let i = 0;
  while (i < slice.length) {
    i = skipSpaces(slice, i);
    const ch = slice[i] ?? "";
    if (!ch) break;
    if (PATTERN_PUNCT.has(ch)) {
      i += 1;
      continue;
    }
    if (ch === "=") {
      i = skipBalanced(slice, i + 1, false);
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < slice.length && isIdentChar(slice[end])) end += 1;
      const after = skipSpaces(slice, end);
      if (slice[after] === ":") {
        i = after + 1;
        continue;
      }
      out.add(slice.slice(i, end));
      i = end;
      continue;
    }
    i += 1;
  }
}

function findMatchingParen(code: string, openIdx: number): number {
  let depth = 0;
  for (let j = openIdx; j < code.length; j += 1) {
    if (code[j] === "(") depth += 1;
    else if (code[j] === ")") {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

function collectParamListBindings(stripped: string, out: Set<string>): void {
  for (let i = 0; i < stripped.length; i += 1) {
    if (stripped[i] !== "(") continue;
    const closeIdx = findMatchingParen(stripped, i);
    if (closeIdx === -1) continue;
    const nextIdx = skipSpaces(stripped, closeIdx + 1);
    if (stripped[nextIdx] === "{" || stripped.startsWith("=>", nextIdx)) {
      collectPatternBindings(stripped.slice(i + 1, closeIdx), out);
    }
  }
}

function collectVarBindings(stripped: string, out: Set<string>): void {
  for (const m of stripped.matchAll(
    /(?<![A-Za-z0-9_$.])(?:var|let|const)\b/g,
  )) {
    let i = m.index + m[0].length;
    while (i < stripped.length) {
      const start = skipSpaces(stripped, i);
      const end = skipBalanced(stripped, start, true);
      collectPatternBindings(stripped.slice(start, end), out);
      i = stripped[end] === "=" ? skipBalanced(stripped, end + 1, false) : end;
      if (stripped[i] !== ",") break;
      i += 1;
    }
  }
}

function collectLocalDeclarations(stripped: string): Set<string> {
  const declared = new Set<string>();
  const directRe =
    /(?<![A-Za-z0-9_$.])(?:(?:function\s*\*?|class)\s+([A-Za-z_$][\w$]*)\b|([A-Za-z_$][\w$]*)\s*=>)/g;
  for (const m of stripped.matchAll(directRe)) {
    const name = m[1] ?? m[2];
    if (name) declared.add(name);
  }
  collectVarBindings(stripped, declared);
  collectParamListBindings(stripped, declared);
  return declared;
}

function collectImportInfo(statements: readonly ModuleStmtInfo[]): {
  readonly importedLocals: Set<string>;
  readonly jsxRuntimeFns: Set<string>;
} {
  const importedLocals = new Set<string>();
  const jsxRuntimeFns = new Set<string>();
  for (const stmt of statements) {
    if (stmt.kind !== "import") continue;
    for (const local of stmt.localNames) importedLocals.add(local);
    if (!JSX_RUNTIME_SPECIFIERS.has(stmt.specifier)) continue;
    for (const [imp, local] of stmt.namedPairs) {
      if (JSX_RUNTIME_EXPORTS.has(imp)) jsxRuntimeFns.add(local);
    }
  }
  return { importedLocals, jsxRuntimeFns };
}

export function checkUnboundUiComponents(
  statements: readonly ModuleStmtInfo[],
  stripped: string,
): void {
  const { importedLocals, jsxRuntimeFns } = collectImportInfo(statements);
  if (jsxRuntimeFns.size === 0) return;

  const used: string[] = [];
  const seen = new Set<string>();
  const pattern = new RegExp(
    `(?<![A-Za-z0-9_$.])(?:${[...jsxRuntimeFns].join("|")})\\s*\\(\\s*([A-Z][\\w$]*)\\s*,`,
    "g",
  );
  for (const m of stripped.matchAll(pattern)) {
    const name = m[1];
    if (name && UI_COMPONENT_EXPORTS.has(name) && !seen.has(name)) {
      seen.add(name);
      used.push(name);
    }
  }
  if (used.length === 0) return;

  const locals = collectLocalDeclarations(stripped);
  const unbound = used.filter(
    (name) => !importedLocals.has(name) && !locals.has(name),
  );
  if (unbound.length === 0) return;
  if (unbound.length === 1) {
    throw new Error(
      `Unbound UI component <${unbound[0]}>: add import { ${unbound[0]} } from "@/ui".`,
    );
  }
  const tags = unbound.map((n) => `<${n}>`).join(", ");
  throw new Error(
    `Unbound UI components ${tags}: add import { ${unbound.join(", ")} } from "@/ui".`,
  );
}
