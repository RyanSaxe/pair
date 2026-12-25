/** `in:<namespace>` search syntax: parsing, completion, and rewriting. */
import type { SearchHit } from "@ryansaxe/pair-protocol";

interface TokenMatch {
  readonly raw: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

export interface NamespaceTokenSpan extends TokenMatch {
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

const NAMESPACE_TOKEN_RE = /(?:^|\s)(in:(\S*))/gi;

function findNamespaceTokens(raw: string): TokenMatch[] {
  return Array.from(raw.matchAll(NAMESPACE_TOKEN_RE), (hit) => {
    const [full, token = "", value = ""] = hit;
    const end = hit.index + full.length;
    return { raw: token, value, start: end - token.length, end };
  });
}

const collapseSpaces = (text: string): string =>
  text.replaceAll(/\s+/g, " ").trim();

const removeNamespaceTokens = (raw: string): string =>
  collapseSpaces(raw.replaceAll(NAMESPACE_TOKEN_RE, " "));

const matchPrefix = (namespaces: readonly string[], prefix: string): string[] =>
  namespaces.filter((ns) => ns.toLowerCase().startsWith(prefix.toLowerCase()));

const textSegment = (text: string): MirrorSegment => ({
  kind: "text",
  text,
  unknown: false,
});

/** A prefix still being typed is not unknown yet; one left behind is. */
function resolveNamespace(
  token: TokenMatch,
  knownNamespaces: readonly string[],
  caret: number | null,
) {
  const candidates = matchPrefix(knownNamespaces, token.value);
  const active =
    candidates.find((ns) => ns.length === token.value.length) ?? null;
  const caretInToken =
    caret !== null && caret >= token.start && caret <= token.end;
  const stillTyping = caretInToken && candidates.length > 0;
  return { active, unknown: token.value !== "" && !active && !stillTyping };
}

export function parseWorkbenchQuery(options: {
  readonly raw: string;
  readonly knownNamespaces: readonly string[];
  readonly caret?: number | null;
}): ParsedWorkbenchQuery {
  const { raw, knownNamespaces, caret = null } = options;
  const first = findNamespaceTokens(raw)[0];
  if (!first) {
    return {
      raw,
      searchText: raw.trim(),
      activeNamespace: null,
      unknownNamespace: null,
      token: null,
      segments: raw ? [textSegment(raw)] : [],
    };
  }
  const { active, unknown } = resolveNamespace(first, knownNamespaces, caret);
  const before = raw.slice(0, first.start);
  const after = raw.slice(first.end);
  const token: MirrorSegment = { kind: "token", text: first.raw, unknown };
  return {
    raw,
    searchText: `${before.trim()} ${after.trim()}`.trim(),
    activeNamespace: active,
    unknownNamespace: unknown ? first.value : null,
    token: { ...first, unknown },
    segments: [textSegment(before), token, textSegment(after)].filter(
      (seg) => seg.text,
    ),
  };
}

export function detectNamespaceCompletion(options: {
  readonly raw: string;
  readonly caret: number;
  readonly knownNamespaces: readonly string[];
}): NamespaceCompletionState | null {
  const { raw, caret, knownNamespaces } = options;
  const active = findNamespaceTokens(raw).find(
    (tok) => caret >= tok.start + "in:".length && caret <= tok.end,
  );
  if (!active) return null;
  const prefix = active.value;
  const matches = matchPrefix(knownNamespaces, prefix);
  const alreadyComplete =
    matches.length === 1 &&
    matches[0]?.length === prefix.length &&
    caret === active.end;
  if (alreadyComplete) return null;
  return {
    tokenStart: active.start,
    tokenEnd: active.end,
    prefix,
    matches,
    unknownPrefix: matches.length === 0 && prefix ? prefix : null,
  };
}

export function applyNamespaceCompletion(options: {
  readonly raw: string;
  readonly tokenStart: number;
  readonly tokenEnd: number;
  readonly namespace: string;
}): { readonly query: string; readonly caret: number } {
  const { raw, tokenStart, tokenEnd, namespace } = options;
  const before = removeNamespaceTokens(raw.slice(0, tokenStart));
  const after = removeNamespaceTokens(raw.slice(tokenEnd));
  const head = `${before ? `${before} ` : ""}in:${namespace} `;
  return { query: `${head}${after}`, caret: head.length };
}

export const hasNamespaceToken = (rawQuery: string): boolean =>
  findNamespaceTokens(rawQuery).length > 0;

export function setNamespaceInQuery(
  rawQuery: string,
  namespace: string | null,
): string {
  const text = removeNamespaceTokens(rawQuery);
  return namespace ? `in:${namespace} ${text}` : text;
}

export function collectNamespaces(options: {
  readonly hits: readonly SearchHit[];
  readonly activeNamespace: string | null;
  readonly knownNamespaces: readonly string[];
}): string[] {
  const names = new Set([
    ...options.knownNamespaces,
    ...options.hits.map((hit) => hit.document.namespace),
    options.activeNamespace ?? "",
  ]);
  names.delete("");
  return Array.from(names).toSorted((a, b) => a.localeCompare(b));
}
