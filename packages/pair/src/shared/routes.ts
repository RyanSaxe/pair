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
  const round = parsePositiveRound(parts[3]);
  if (round === null) return null;
  if (parts.length === 5 && parts[4] === "agreed") {
    return { view: "agreed", round };
  }
  if (parts.length === 6 && parts[4] === "p") {
    const page = decodePathPart(parts[5]);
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
