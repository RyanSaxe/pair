/**
 * Isomorphic Pair session route parser and builder shared by Node SSR and the
 * browser shell client.
 */
export interface ParsedSessionRoute {
  readonly view: "agreed" | "work" | "page";
  readonly page?: string;
  readonly round?: number;
}

function decodePathPart(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function parsePositiveRound(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const round = Number(raw);
  return Number.isInteger(round) && round > 0 ? round : null;
}

function parseRoundSubroute(
  parts: readonly string[],
): ParsedSessionRoute | null {
  const round = parsePositiveRound(parts[4]);
  if (round === null) return null;
  if (parts.length === 5) return { view: "agreed", round };
  if (parts.length === 6 && (parts[5] === "agreed" || parts[5] === "work")) {
    return { view: parts[5], round };
  }
  if (parts.length === 7 && parts[5] === "p") {
    const page = decodePathPart(parts[6]);
    return page ? { view: "page", page, round } : null;
  }
  return null;
}

function parseSessionSubroute(
  parts: readonly string[],
): ParsedSessionRoute | null {
  if (parts.length === 3) return { view: "agreed" };
  const head = parts[3];
  if (parts.length === 4 && (head === "agreed" || head === "work")) {
    return { view: head };
  }
  if (parts.length === 5 && head === "p") {
    const page = decodePathPart(parts[4]);
    return page ? { view: "page", page } : null;
  }
  return head === "r" ? parseRoundSubroute(parts) : null;
}

export function parseSameSessionRoute(
  pathname: string,
  sessionId: string,
): ParsedSessionRoute | null {
  const parts = pathname.split("/");
  if (parts[0] !== "" || parts[1] !== "s") return null;
  if (decodePathPart(parts[2]) !== sessionId) return null;
  return parseSessionSubroute(parts);
}

export interface ParsedAnySessionRoute {
  readonly sessionId: string;
  readonly route: ParsedSessionRoute;
}

export function parseAnySessionRoute(
  pathname: string,
): ParsedAnySessionRoute | null {
  const parts = pathname.split("/");
  if (parts[0] !== "" || parts[1] !== "s") return null;
  const sessionId = decodePathPart(parts[2]);
  if (!sessionId) return null;
  const route = parseSessionSubroute(parts);
  return route ? { sessionId, route } : null;
}

export function isSameParsedSessionRoute(
  a: ParsedSessionRoute | null,
  b: ParsedSessionRoute | null,
): boolean {
  if (!a || !b) return false;
  return a.view === b.view && a.page === b.page && a.round === b.round;
}

export function buildSessionRoute(
  sessionId: string,
  route: ParsedSessionRoute,
): string {
  const sid = encodeURIComponent(sessionId);
  if (route.view === "work") return `/s/${sid}/work`;
  if (route.view === "page" && route.page) {
    const pid = encodeURIComponent(route.page);
    return route.round === undefined
      ? `/s/${sid}/p/${pid}`
      : `/s/${sid}/r/${route.round}/p/${pid}`;
  }
  return route.round === undefined
    ? `/s/${sid}/agreed`
    : `/s/${sid}/r/${route.round}/agreed`;
}

/** Links to Agreed, or to one page, as it stood in the given round. */
export function roundRoute(
  session: { readonly id: string; readonly round: number },
  roundNumber: number,
  page?: string,
): string {
  const round = roundNumber === session.round ? undefined : roundNumber;
  return buildSessionRoute(
    session.id,
    page === undefined
      ? { view: "agreed", round }
      : { view: "page", page, round },
  );
}

const PREVIEW_QUERY_KEYS = ["pair_preview", "__pair_preview"] as const;

export function hasPreviewQueryParam(search: string): boolean {
  try {
    const params = new URLSearchParams(search);
    return PREVIEW_QUERY_KEYS.some((key) => params.get(key) === "1");
  } catch {
    return false;
  }
}

export function preservePreviewSearch(
  targetSearch: string,
  currentSearch: string,
): string {
  const cur = new URLSearchParams(currentSearch);
  const next = new URLSearchParams(targetSearch);
  let changed = false;
  for (const key of PREVIEW_QUERY_KEYS) {
    if (cur.get(key) === "1" && next.get(key) !== "1") {
      next.set(key, "1");
      changed = true;
    }
  }
  if (!changed) return targetSearch;
  const serialized = next.toString();
  return serialized ? `?${serialized}` : "";
}

export function preservePreviewHref(
  href: string,
  currentSearch: string,
): string {
  if (!hasPreviewQueryParam(currentSearch)) return href;
  try {
    const parsed = new URL(href, "http://pair.local");
    const nextSearch = preservePreviewSearch(parsed.search, currentSearch);
    if (nextSearch === parsed.search) return href;
    const isAbsolute = /^[a-z][a-z0-9+.-]*:/i.test(href);
    return isAbsolute
      ? `${parsed.origin}${parsed.pathname}${nextSearch}${parsed.hash}`
      : `${parsed.pathname}${nextSearch}${parsed.hash}`;
  } catch {
    return href;
  }
}
