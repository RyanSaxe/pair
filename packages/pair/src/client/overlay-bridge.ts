import type {
  OverlayApi,
  OverlayRuntimeConfig,
  OverlayStatusPayload,
  PairViewFragmentPayload,
} from "./types.ts";
import { isRecord } from "./types.ts";

export function getOverlayApi(): OverlayApi | null {
  const raw: unknown = Reflect.get(window, "__PAIR_OVERLAY_API__");
  return isRecord(raw) ? raw : null;
}

export function getOverlayConfig(): OverlayRuntimeConfig | null {
  const raw: unknown = Reflect.get(window, "__PAIR_OVERLAY_CONFIG__");
  return isRecord(raw) ? raw : null;
}

export function dispatchOverlayEvent(name: string, detail?: unknown): void {
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

export function sendOverlayStatus(detail: OverlayStatusPayload): void {
  const api = getOverlayApi();
  if (typeof api?.pushStatus === "function") {
    api.pushStatus(detail);
    return;
  }
  dispatchOverlayEvent("pair-overlay:push-status", detail);
}

export function pushOverlayStatus(
  key: string,
  tone: "neutral" | "warn" | "ok" | "danger",
  text: string,
): void {
  sendOverlayStatus({ key, kind: "event", tone, text });
}

export function setOverlayDockActionBadge(
  id: string,
  badge: number | null,
): void {
  const api = getOverlayApi();
  if (typeof api?.setDockActionBadge === "function") {
    api.setDockActionBadge(id, badge);
    return;
  }
  dispatchOverlayEvent("pair-overlay:set-dock-action", { id, badge });
}

export function setOverlayDockHidden(hidden: boolean): void {
  const api = getOverlayApi();
  if (typeof api?.setDockHidden === "function") {
    api.setDockHidden(hidden);
    return;
  }
  dispatchOverlayEvent("pair-overlay:set-dock-hidden", { hidden });
}

export function openOverlayModal(spec: Record<string, unknown>): boolean {
  const api = getOverlayApi();
  if (typeof api?.openModal !== "function") return false;
  api.openModal(spec);
  return true;
}

export function closeOverlayModal(id: string): void {
  const api = getOverlayApi();
  if (typeof api?.closeModal === "function") {
    api.closeModal(id);
  }
}

function dispatchRouteChange(
  data: PairViewFragmentPayload,
  detail: Readonly<Record<string, unknown>>,
): void {
  const { route, round, sendIntents } = data;
  dispatchOverlayEvent("pair-overlay:route-changed", {
    route,
    round,
    ...detail,
    ...(sendIntents ? { sendIntents } : {}),
  });
}

/** Tells the overlay which view it now covers and what may be sent from it. */
export function syncOverlayRoute(
  data: PairViewFragmentPayload,
  readOnlyNotes: boolean,
): void {
  const { sendIntents, outline, sendDisabledReason } = data;
  const scopeCommentsByRevision = data.route.endsWith("/agreed");
  const cfg = getOverlayConfig();
  if (cfg) {
    Object.assign(cfg, {
      revision: data.round,
      readOnlyNotes,
      sendDisabledReason: sendDisabledReason || undefined,
      scopeCommentsByRevision,
      suppressStatusPill: false,
      outline: outline ?? undefined,
      ...(sendIntents ? { sendIntents } : {}),
    });
  }
  dispatchRouteChange(data, {
    isSnapshot: data.isSnapshot,
    readOnlyNotes,
    sendDisabledReason: sendDisabledReason || null,
    scopeCommentsByRevision,
    suppressStatusPill: false,
    outline: outline ?? null,
  });
}

export function syncOverlayIntents(data: PairViewFragmentPayload): void {
  const { sendIntents } = data;
  const cfg = getOverlayConfig();
  if (!sendIntents || !cfg) return;
  const isChanged =
    JSON.stringify(cfg.sendIntents) !== JSON.stringify(sendIntents);
  cfg.sendIntents = sendIntents;
  if (isChanged) dispatchRouteChange(data, {});
}
