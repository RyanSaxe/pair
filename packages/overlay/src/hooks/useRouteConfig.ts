/** Route-scoped overlay config the host page updates through CustomEvents. */
import { useEffect, useState } from "react";
import type {
  OverlayConfig,
  OverlayOutlineConfig,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  readBool,
  readFiniteOr,
  readOptionalTrimmed,
  toRecord,
} from "../lib/decode.ts";
import { recordHubVisit } from "../lib/navigation.ts";
import { readEventDetail, useWindowEvents } from "./events.ts";

export interface RouteConfigState {
  readonly readOnlyNotes: boolean;
  readonly sendDisabledReason: string | undefined;
  readonly scopeCommentsByRevision: boolean;
  readonly suppressStatusPill: boolean;
  readonly loadedRevision: number;
  readonly outline: OverlayOutlineConfig | undefined;
  readonly sendIntents: readonly SendIntentOption[] | undefined;
}

const isOutlineConfig = (raw: unknown): raw is OverlayOutlineConfig =>
  Array.isArray(toRecord(raw)?.pages);

function isSendIntentOption(raw: unknown): raw is SendIntentOption {
  const rec = toRecord(raw);
  return typeof rec?.id === "string" && typeof rec.label === "string";
}

/** Keeps the page being read current while the rest of the outline updates. */
function mergeLiveOutline(
  prev: OverlayOutlineConfig | undefined,
  next: OverlayOutlineConfig,
): OverlayOutlineConfig {
  const currentId = prev?.pages.find((p) => p.current)?.id;
  const matched = next.pages.find((p) => p.id === currentId);
  if (!prev || !matched || next.kind !== "collection") return next;
  return {
    ...next,
    currentRevision: prev.currentRevision,
    latestRevision: matched.latestRevision,
    latestHref: matched.href,
    pages: next.pages.map((p) => ({ ...p, current: p.id === currentId })),
  };
}

/** Null clears an optional field, a wrong type leaves the previous value. */
function nextOptional<T>(
  raw: unknown,
  prev: T | undefined,
  parse: { readonly accepts: boolean; readonly value: T | undefined },
): T | undefined {
  if (raw === null) return undefined;
  return parse.accepts ? parse.value : prev;
}

function applyRouteDetail(
  prev: RouteConfigState,
  detail: Record<string, unknown>,
): RouteConfigState {
  const { outline, sendDisabledReason } = detail;
  const intents = Array.isArray(detail.sendIntents)
    ? detail.sendIntents.filter(isSendIntentOption)
    : null;
  return {
    readOnlyNotes: readBool(detail, "readOnlyNotes") ?? prev.readOnlyNotes,
    scopeCommentsByRevision:
      readBool(detail, "scopeCommentsByRevision") ??
      prev.scopeCommentsByRevision,
    suppressStatusPill:
      readBool(detail, "suppressStatusPill") ?? prev.suppressStatusPill,
    loadedRevision: readFiniteOr(detail.round, prev.loadedRevision),
    outline: nextOptional(outline, prev.outline, {
      accepts: isOutlineConfig(outline),
      value: isOutlineConfig(outline) ? outline : undefined,
    }),
    sendIntents: nextOptional(detail.sendIntents, prev.sendIntents, {
      accepts: intents !== null,
      value: intents?.length ? intents : undefined,
    }),
    sendDisabledReason: nextOptional(
      sendDisabledReason,
      prev.sendDisabledReason,
      {
        accepts: typeof sendDisabledReason === "string",
        value: readOptionalTrimmed(sendDisabledReason),
      },
    ),
  };
}

export function useOverlayRouteConfig(
  config: OverlayConfig,
  onReadOnlyEnabled: () => void,
): RouteConfigState {
  const [state, setState] = useState<RouteConfigState>(() => ({
    readOnlyNotes: config.readOnlyNotes === true,
    sendDisabledReason: config.sendDisabledReason,
    scopeCommentsByRevision: config.scopeCommentsByRevision === true,
    suppressStatusPill: config.suppressStatusPill === true,
    loadedRevision: config.revision,
    outline: config.outline,
    sendIntents: config.sendIntents,
  }));
  useEffect(() => {
    recordHubVisit(config.artifactId);
  }, [config.artifactId]);
  useWindowEvents(["pair-overlay:route-changed"], (event) => {
    const detail = readEventDetail(event);
    if (!detail) return;
    if (detail.readOnlyNotes === true) onReadOnlyEnabled();
    setState((prev) => applyRouteDetail(prev, detail));
  });
  useWindowEvents(["pair-overlay:outline-updated"], (event) => {
    const next = readEventDetail(event);
    if (!isOutlineConfig(next)) return;
    setState((prev) => ({
      ...prev,
      outline: mergeLiveOutline(prev.outline, next),
    }));
  });
  return state;
}

const readSidebarOpen = (): boolean =>
  typeof document !== "undefined" &&
  document.documentElement.hasAttribute("data-pair-sidebar-open");

export function useSidebarOpen(): boolean {
  const [open, setOpen] = useState(readSidebarOpen);
  useWindowEvents(["pair-overlay:sidebar-toggled"], (event) =>
    setOpen(
      readBool(readEventDetail(event) ?? {}, "open") ?? readSidebarOpen(),
    ),
  );
  return open;
}
