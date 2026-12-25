import { preservePreviewSearch } from "../shared/routes.ts";
import type { ParsedSessionRoute } from "../shared/routes.ts";
import type { PairViewFragmentPayload } from "./types.ts";
import { parseViewFragment } from "./types.ts";

function buildViewUrl(
  sessionId: string,
  { view, page, round }: ParsedSessionRoute,
  search: string,
): string {
  const current = new URLSearchParams(
    preservePreviewSearch(search, window.location.search),
  );
  const params = new URLSearchParams({ view });
  for (const key of ["rev", "pair_preview", "__pair_preview"]) {
    const value = current.get(key);
    if (value) params.set(key, value);
  }
  if (page) params.set("page", page);
  if (round !== undefined) params.set("round", String(round));
  return `/api/pair/sessions/${encodeURIComponent(sessionId)}/view?${params.toString()}`;
}

/** Fetches one view. `data` is null when the hub refused or sent nothing usable. */
export async function fetchView(options: {
  readonly sessionId: string;
  readonly route: ParsedSessionRoute;
  readonly search: string;
  readonly signal?: AbortSignal;
}): Promise<{
  readonly status: number;
  readonly data: PairViewFragmentPayload | null;
}> {
  const res = await fetch(
    buildViewUrl(options.sessionId, options.route, options.search),
    {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: options.signal,
    },
  );
  return {
    status: res.status,
    data: res.ok ? parseViewFragment(await res.json()) : null,
  };
}
