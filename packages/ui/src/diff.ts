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

export interface SplitRow {
  left?: DiffRow;
  right?: DiffRow;
}

function buildLcsTable(a: string[], b: string[]): number[][] {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
    Array.from({ length: b.length + 1 }, () => 0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const row = dp[i];
      const nextRow = dp[i + 1];
      if (!row || !nextRow) continue;
      row[j] =
        a[i] === b[j]
          ? (nextRow[j + 1] ?? 0) + 1
          : Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  return dp;
}

function tokenizeWithOffsets(
  text: string,
): Array<{ token: string; start: number; end: number }> {
  const tokens: Array<{ token: string; start: number; end: number }> = [];
  const regex = /\s+|\w+|[^\s\w]+/g;
  let match = regex.exec(text);
  while (match !== null) {
    tokens.push({
      token: match[0],
      start: match.index,
      end: match.index + match[0].length,
    });
    match = regex.exec(text);
  }
  return tokens;
}

function trimmedRange(
  text: string,
  start: number,
  end: number,
): { start: number; end: number } | undefined {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(text[s] ?? "")) s += 1;
  while (e > s && /\s/.test(text[e - 1] ?? "")) e -= 1;
  return e > s ? { start: s, end: e } : undefined;
}

function tokenSpan(
  text: string,
  tokens: Array<{ token: string; start: number; end: number }>,
  bounds: { startIdx: number; endIdx: number },
): { start: number; end: number } | undefined {
  if (bounds.endIdx <= bounds.startIdx) return undefined;
  const first = tokens[bounds.startIdx];
  const last = tokens[bounds.endIdx - 1];
  if (!first || !last) return undefined;
  return trimmedRange(text, first.start, last.end);
}

function computeWordEmphasis(
  removed: string,
  added: string,
): {
  delRange?: { start: number; end: number };
  addRange?: { start: number; end: number };
} {
  const a = tokenizeWithOffsets(removed);
  const b = tokenizeWithOffsets(added);
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix]?.token === b[prefix]?.token) prefix += 1;

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix]?.token === b[b.length - 1 - suffix]?.token
  ) {
    suffix += 1;
  }

  return {
    delRange: tokenSpan(removed, a, {
      startIdx: prefix,
      endIdx: a.length - suffix,
    }),
    addRange: tokenSpan(added, b, {
      startIdx: prefix,
      endIdx: b.length - suffix,
    }),
  };
}

function annotateInlinePairs(rows: DiffRow[]): void {
  let i = 0;
  while (i < rows.length) {
    if (rows[i]?.kind !== "del") {
      i += 1;
      continue;
    }
    const dels = consumeKind(rows, i, "del");
    const adds = consumeKind(rows, dels.nextIndex, "add");
    const count = Math.min(dels.items.length, adds.items.length);
    for (let k = 0; k < count; k += 1) {
      const delRow = dels.items[k];
      const addRow = adds.items[k];
      if (!delRow || !addRow) continue;
      const { delRange, addRange } = computeWordEmphasis(
        delRow.text,
        addRow.text,
      );
      delRow.emphasis = delRange;
      addRow.emphasis = addRange;
    }
    i = adds.nextIndex;
  }
}

function nextDiffStep(
  a: string[],
  b: string[],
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

function walkLcs(a: string[], b: string[], dp: number[][]): DiffRow[] {
  const rows: DiffRow[] = [];
  const pos = { i: 0, j: 0, dp };
  while (pos.i < a.length && pos.j < b.length) {
    rows.push(nextDiffStep(a, b, pos));
  }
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
  if (text.endsWith("\n")) return text.slice(0, -1);
  return text;
}

export function computeLineDiff(before: string, after: string): DiffRow[] {
  const a = trimSingleTrailingNewline(before).split("\n");
  const b = trimSingleTrailingNewline(after).split("\n");
  const rows = walkLcs(a, b, buildLcsTable(a, b));
  annotateInlinePairs(rows);
  return rows;
}

function consumeKind(
  rows: DiffRow[],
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

export function pairSplitRows(rows: DiffRow[]): SplitRow[] {
  const out: SplitRow[] = [];
  let i = 0;
  while (i < rows.length) {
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
