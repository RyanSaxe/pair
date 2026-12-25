import {
  hasPreviewQueryParam,
  parseSameSessionRoute,
} from "../shared/routes.ts";
import type { SeenPages } from "./types.ts";
import { isRecord, parseSeenPagesPayload } from "./types.ts";

const REFRESH_DELAY_MS = 120;
const RESUME_DELAY_MS = 800;

function isLiveView(sessionId: string): boolean {
  const route = parseSameSessionRoute(window.location.pathname, sessionId);
  return (
    route?.view === "work" ||
    document.querySelector(".pair-doc .pair-loading-card") !== null
  );
}

/** Refreshes the view when the hub reports a change it shows. */
export function installHubEvents(options: {
  readonly sessionId: string;
  readonly refresh: () => void;
  readonly onSeenPages: (round: number, pages: SeenPages) => void;
}): { readonly scheduleRefresh: () => void } {
  const { sessionId } = options;
  let timer: number | undefined;
  const schedule = (delay: number): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(options.refresh, delay);
  };
  const scheduleRefresh = (): void => schedule(REFRESH_DELAY_MS);
  if (hasPreviewQueryParam(window.location.search)) {
    return { scheduleRefresh: () => {} };
  }

  function handleCollectionUpdate(payload: Record<string, unknown>): void {
    if (payload.collectionId !== sessionId) return;
    const pages =
      payload.kind === "pages:seen"
        ? parseSeenPagesPayload(payload.seenPages)
        : undefined;
    if (pages && typeof payload.round === "number") {
      options.onSeenPages(payload.round, pages);
    } else scheduleRefresh();
  }

  window.addEventListener("pair:hub-event", (evt) => {
    const detail: unknown = evt instanceof CustomEvent ? evt.detail : null;
    if (!isRecord(detail) || !isRecord(detail.payload)) return;
    const { type, payload } = detail;
    if (type === "collection:updated") handleCollectionUpdate(payload);
    else if (
      payload.targetId === sessionId &&
      (type === "progress:updated" ||
        type === "status:updated" ||
        type === "feedback:created") &&
      isLiveView(sessionId)
    ) {
      scheduleRefresh();
    }
  });
  window.addEventListener("pair:hub-reconnected", scheduleRefresh);
  window.addEventListener("pageshow", () => schedule(RESUME_DELAY_MS));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") schedule(RESUME_DELAY_MS);
  });
  return { scheduleRefresh };
}
