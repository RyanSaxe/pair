/**
 * Pure query parser, inline `in:<namespace>` completion helpers, and URL
 * `?inbox=1&thread=<id>` reader for the Split Command Workbench.
 */

export interface NamespaceTokenSpan {
  readonly raw: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
  readonly unknown: boolean;
}

export interface MirrorSegment {
  readonly kind: "text" | "token";
  readonly text: string;
  readonly unknown: boolean;
}

export interface ParsedWorkbenchQuery {
  readonly raw: string;
  readonly searchText: string;
  readonly activeNamespace: string | null;
  readonly unknownNamespace: string | null;
  readonly token: NamespaceTokenSpan | null;
  readonly segments: readonly MirrorSegment[];
}

export interface NamespaceCompletionState {
  readonly tokenStart: number;
  readonly tokenEnd: number;
  readonly prefix: string;
  readonly matches: readonly string[];
  readonly unknownPrefix: string | null;
}

export interface InboxLocationParams {
  readonly openInbox: boolean;
  readonly threadId: string | null;
}

const IN_TOKEN_RE = /(?:^|\s)(in:([^\s]*))/gi;

interface RawTokenMatch {
  readonly raw: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

function findNamespaceTokens(raw: string): RawTokenMatch[] {
  const tokens: RawTokenMatch[] = [];
  IN_TOKEN_RE.lastIndex = 0;
  for (const hit of raw.matchAll(IN_TOKEN_RE)) {
    const full = hit[0];
    const tokenText = hit[1];
    const value = hit[2] ?? "";
    if (!tokenText) continue;
    const leadLen = full.length - tokenText.length;
    const start = hit.index + leadLen;
    tokens.push({
      raw: tokenText,
      value,
      start,
      end: start + tokenText.length,
    });
  }
  return tokens;
}

function findExactNamespace(
  value: string,
  knownNamespaces: readonly string[],
): string | null {
  if (!value) return null;
  const lower = value.toLowerCase();
  for (const ns of knownNamespaces) {
    if (ns.toLowerCase() === lower) return ns;
  }
  return null;
}

function hasNamespacePrefixMatch(
  prefix: string,
  knownNamespaces: readonly string[],
): boolean {
  const lower = prefix.toLowerCase();
  return knownNamespaces.some((ns) => ns.toLowerCase().startsWith(lower));
}

function buildMirrorSegments(
  raw: string,
  token: NamespaceTokenSpan | null,
): MirrorSegment[] {
  if (!raw) return [];
  if (!token) return [{ kind: "text", text: raw, unknown: false }];
  const segments: MirrorSegment[] = [];
  if (token.start > 0) {
    segments.push({
      kind: "text",
      text: raw.slice(0, token.start),
      unknown: false,
    });
  }
  segments.push({
    kind: "token",
    text: raw.slice(token.start, token.end),
    unknown: token.unknown,
  });
  if (token.end < raw.length) {
    segments.push({
      kind: "text",
      text: raw.slice(token.end),
      unknown: false,
    });
  }
  return segments;
}

function stripTokenFromQuery(raw: string, token: RawTokenMatch): string {
  const before = raw.slice(0, token.start).trim();
  const after = raw.slice(token.end).trim();
  if (before && after) return `${before} ${after}`;
  return before || after;
}

function isTokenBeingTyped(
  token: RawTokenMatch,
  caret: number | null,
): boolean {
  return caret !== null && caret >= token.start && caret <= token.end;
}

export function parseWorkbenchQuery(options: {
  readonly raw: string;
  readonly knownNamespaces: readonly string[];
  readonly caret?: number | null;
}): ParsedWorkbenchQuery {
  const { raw, knownNamespaces, caret = null } = options;
  const tokens = findNamespaceTokens(raw);
  const first = tokens[0] ?? null;
  if (!first) {
    return {
      raw,
      searchText: raw.trim(),
      activeNamespace: null,
      unknownNamespace: null,
      token: null,
      segments: buildMirrorSegments(raw, null),
    };
  }

  const exact = findExactNamespace(first.value, knownNamespaces);
  const typingPrefix =
    first.value.length > 0 &&
    isTokenBeingTyped(first, caret) &&
    hasNamespacePrefixMatch(first.value, knownNamespaces);
  const unknown = first.value.length > 0 && exact === null && !typingPrefix;

  const token: NamespaceTokenSpan = {
    ...first,
    unknown,
  };
  return {
    raw,
    searchText: stripTokenFromQuery(raw, first),
    activeNamespace: exact,
    unknownNamespace: unknown ? first.value : null,
    token,
    segments: buildMirrorSegments(raw, token),
  };
}

export function detectNamespaceCompletion(options: {
  readonly raw: string;
  readonly caret: number;
  readonly knownNamespaces: readonly string[];
}): NamespaceCompletionState | null {
  const { raw, caret, knownNamespaces } = options;
  const tokens = findNamespaceTokens(raw);
  const active = tokens.find(
    (tok) => caret >= tok.start + 3 && caret <= tok.end,
  );
  if (!active) return null;

  const prefix = active.value;
  const lower = prefix.toLowerCase();
  const matches = knownNamespaces.filter((ns) =>
    ns.toLowerCase().startsWith(lower),
  );
  const exactOnly =
    matches.length === 1 &&
    matches[0]?.toLowerCase() === lower &&
    caret === active.end;
  if (exactOnly) return null;

  return {
    tokenStart: active.start,
    tokenEnd: active.end,
    prefix,
    matches,
    unknownPrefix: matches.length === 0 && prefix.length > 0 ? prefix : null,
  };
}

export function applyNamespaceCompletion(options: {
  readonly raw: string;
  readonly tokenStart: number;
  readonly tokenEnd: number;
  readonly namespace: string;
}): { readonly query: string; readonly caret: number } {
  const { raw, tokenStart, tokenEnd, namespace } = options;
  const before = raw.slice(0, tokenStart).replace(IN_TOKEN_RE, " ").trimStart();
  const after = raw.slice(tokenEnd).replace(IN_TOKEN_RE, " ");
  const cleanBefore = before.replace(/\s+$/, "");
  const cleanAfter = after.replace(/^\s+/, "");
  const inserted = `in:${namespace}`;
  const prefix = cleanBefore.length > 0 ? `${cleanBefore} ` : "";
  const suffix = cleanAfter.length > 0 ? ` ${cleanAfter}` : " ";
  const query = `${prefix}${inserted}${suffix}`;
  const caret = prefix.length + inserted.length + 1;
  return { query, caret };
}

export function parseInboxLocationParams(search: string): InboxLocationParams {
  if (!search) return { openInbox: false, threadId: null };
  const params = new URLSearchParams(search);
  const inboxParam = params.get("inbox");
  const rawThread = params.get("thread")?.trim() || null;
  const openInbox = inboxParam === "1" || inboxParam === "true";
  return { openInbox, threadId: openInbox ? rawThread : null };
}
