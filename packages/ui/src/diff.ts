/**
 * Lightweight line-level LCS diff and prefix/suffix inline word emphasis for
 * CodeView unified and split diff modes without extra runtime dependencies.
 */

export interface DiffRow {
  kind: "ctx" | "add" | "del";
  oldLine?: number;
  newLine?: number;
  text: string;
  emphasis?: { start: number; end: number };
}

interface SplitRow {
  left?: DiffRow;
  right?: DiffRow;
}

interface TextToken {
  readonly token: string;
  readonly start: number;
  readonly end: number;
}

function tokenize(text: string): TextToken[] {
  const tokens: TextToken[] = [];
  for (const m of text.matchAll(/\s+|\w+|[^\s\w]+/g)) {
    tokens.push({ token: m[0], start: m.index, end: m.index + m[0].length });
  }
  return tokens;
}

function sliceTrimmedSpan(
  text: string,
  tokens: readonly TextToken[],
  bounds: { readonly start: number; readonly end: number },
): { start: number; end: number } | undefined {
  const first = tokens[bounds.start];
  const last = tokens[bounds.end - 1];
  if (bounds.end <= bounds.start || !first || !last) return undefined;
  let s = first.start;
  let e = last.end;
  while (s < e && /\s/.test(text.charAt(s))) s += 1;
  while (e > s && /\s/.test(text.charAt(e - 1))) e -= 1;
  return e > s ? { start: s, end: e } : undefined;
}

function applyWordEmphasis(delRow: DiffRow, addRow: DiffRow): void {
  const a = tokenize(delRow.text);
  const b = tokenize(addRow.text);
  const minLen = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < minLen && a[prefix]?.token === b[prefix]?.token) prefix += 1;
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix]?.token === b[b.length - 1 - suffix]?.token
  ) {
    suffix += 1;
  }
  delRow.emphasis = sliceTrimmedSpan(delRow.text, a, {
    start: prefix,
    end: a.length - suffix,
  });
  addRow.emphasis = sliceTrimmedSpan(addRow.text, b, {
    start: prefix,
    end: b.length - suffix,
  });
}

function consumeKind(
  rows: readonly DiffRow[],
  start: number,
  kind: "del" | "add",
): { items: DiffRow[]; nextIndex: number } {
  const items: DiffRow[] = [];
  let i = start;
  while (i < rows.length && rows[i]?.kind === kind) {
    const item = rows[i];
    if (item) items.push(item);
    i += 1;
  }
  return { items, nextIndex: i };
}

function buildLcsTable(a: readonly string[], b: readonly string[]): number[][] {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
    Array.from({ length: b.length + 1 }, () => 0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    if (!row || !nextRow) continue;
    for (let j = b.length - 1; j >= 0; j -= 1) {
      row[j] =
        a[i] === b[j]
          ? (nextRow[j + 1] ?? 0) + 1
          : Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  return dp;
}

function stepLcs(
  a: readonly string[],
  b: readonly string[],
  pos: { i: number; j: number; dp: number[][] },
): DiffRow {
  const left = a[pos.i] ?? "";
  const right = b[pos.j] ?? "";
  if (left === right) {
    pos.i += 1;
    pos.j += 1;
    return { kind: "ctx", oldLine: pos.i, newLine: pos.j, text: left };
  }
  if ((pos.dp[pos.i + 1]?.[pos.j] ?? 0) >= (pos.dp[pos.i]?.[pos.j + 1] ?? 0)) {
    pos.i += 1;
    return { kind: "del", oldLine: pos.i, text: left };
  }
  pos.j += 1;
  return { kind: "add", newLine: pos.j, text: right };
}

function walkLcs(
  a: readonly string[],
  b: readonly string[],
  dp: number[][],
): DiffRow[] {
  const rows: DiffRow[] = [];
  const pos = { i: 0, j: 0, dp };
  while (pos.i < a.length && pos.j < b.length) rows.push(stepLcs(a, b, pos));
  for (let i = pos.i; i < a.length; i += 1) {
    rows.push({ kind: "del", oldLine: i + 1, text: a[i] ?? "" });
  }
  for (let j = pos.j; j < b.length; j += 1) {
    rows.push({ kind: "add", newLine: j + 1, text: b[j] ?? "" });
  }
  return rows;
}

export function trimSingleTrailingNewline(text: string): string {
  if (text.endsWith("\r\n")) return text.slice(0, -2);
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

export function computeLineDiff(before: string, after: string): DiffRow[] {
  const a = trimSingleTrailingNewline(before).split("\n");
  const b = trimSingleTrailingNewline(after).split("\n");
  const rows = walkLcs(a, b, buildLcsTable(a, b));
  for (let i = 0; i < rows.length;) {
    if (rows[i]?.kind !== "del") {
      i += 1;
      continue;
    }
    const dels = consumeKind(rows, i, "del");
    const adds = consumeKind(rows, dels.nextIndex, "add");
    const count = Math.min(dels.items.length, adds.items.length);
    for (let k = 0; k < count; k += 1) {
      const d = dels.items[k];
      const ad = adds.items[k];
      if (d && ad) applyWordEmphasis(d, ad);
    }
    i = adds.nextIndex;
  }
  return rows;
}

export function pairSplitRows(rows: DiffRow[]): SplitRow[] {
  const out: SplitRow[] = [];
  for (let i = 0; i < rows.length;) {
    const row = rows[i];
    if (!row) break;
    if (row.kind === "ctx") {
      out.push({ left: row, right: row });
      i += 1;
      continue;
    }
    const delRun = consumeKind(rows, i, "del");
    const addRun = consumeKind(rows, delRun.nextIndex, "add");
    i = addRun.nextIndex;
    const count = Math.max(delRun.items.length, addRun.items.length);
    for (let k = 0; k < count; k += 1) {
      out.push({ left: delRun.items[k], right: addRun.items[k] });
    }
  }
  return out;
}
