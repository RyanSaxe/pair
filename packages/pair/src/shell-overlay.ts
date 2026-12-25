import { deriveLiveness } from "@ryansaxe/pair-protocol";
import type {
  OverlayConfig,
  OverlayOutlineConfig,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { resolvePairSendDisabledReason } from "./round-guards.ts";
import { buildOfflineHandoffPrompt } from "./session-helpers.ts";
import type { PairSession } from "./session-types.ts";
import { countUnseenPages } from "./shell-nav.ts";
import type { NavContext } from "./shell-nav.ts";
import { getPhaseSendIntents } from "./workflow.ts";

export interface OverlayContext extends NavContext {
  readonly outline?: OverlayOutlineConfig;
  readonly overlayPrefs?: OverlayConfig["overlayPrefs"];
  readonly overlayThemeCss?: string;
}

const SIDEBAR_DOCK_ACTION = {
  id: "pair-sidebar",
  label: "Toggle sidebar",
  icon: "sidebar",
  position: "start",
  eventName: "pair:toggle-sidebar",
  shortcut: "\\",
  priority: 90,
} as const;

const LAYOUT_SETTINGS = {
  id: "pair-layout",
  label: "Session",
  eventName: "pair:setting-action",
  fields: [
    {
      id: "reset-frame-width",
      kind: "action",
      label: "Reset frame and sidebar width",
      actionLabel: "Reset",
    },
    {
      id: "export-round",
      kind: "action",
      label: "Export current round HTML",
      actionLabel: "Export",
    },
  ],
} as const;

export function buildSendIntents(session: PairSession): SendIntentOption[] {
  return [...getPhaseSendIntents(session.phase)];
}

/** An earlier round, or an earlier revision of a page, is read only. */
export function isReadOnlyView({
  session,
  round,
  outline,
}: OverlayContext): boolean {
  return (
    round.number !== session.round ||
    Boolean(outline && outline.currentRevision < outline.latestRevision)
  );
}

export function buildOverlayConfig(context: OverlayContext): OverlayConfig {
  const { session, round, view, outline, overlayPrefs } = context;
  const sendDisabledReason = resolvePairSendDisabledReason(session);
  const badge = countUnseenPages(context);
  return {
    artifactId: session.id,
    title: session.title,
    apiBase: `/__pair/api/artifacts/${encodeURIComponent(session.id)}`,
    hubBase: "",
    revision: round.number,
    hasPrevious: round.number > 1,
    hideRevisionFooter: false,
    hostOwnsNavigation: true,
    frameSelector: ".pair-app",
    readOnlyNotes: isReadOnlyView(context),
    scopeCommentsByRevision: view.kind === "agreed",
    suppressStatusPill: false,
    ignoreSelectors: ["[data-pair-ignore]"],
    dockActions: [{ ...SIDEBAR_DOCK_ACTION, ...(badge > 0 ? { badge } : {}) }],
    settingsSections: [
      { ...LAYOUT_SETTINGS, fields: [...LAYOUT_SETTINGS.fields] },
    ],
    sendIntents: buildSendIntents(session),
    liveness: deriveLiveness(session),
    handoffPrompt: buildOfflineHandoffPrompt(session),
    namespace: session.namespace,
    scopeLabel: "session",
    ...(sendDisabledReason ? { sendDisabledReason } : {}),
    ...(outline ? { outline } : {}),
    ...(overlayPrefs ? { overlayPrefs } : {}),
    ...(context.overlayThemeCss ? { themeCss: context.overlayThemeCss } : {}),
  };
}

const STATUS_HEIGHTS: Readonly<Record<string, number>> = {
  hidden: 0,
  active: 0,
  tucked: 22,
};

/** Reserves the compact dock and status bar space before the overlay loads. */
export function buildClearanceStyle(
  overlayPrefs: OverlayConfig["overlayPrefs"],
): string {
  const compact = overlayPrefs?.compact;
  const dockOnTop = compact?.dockSlot === "tc";
  const status = STATUS_HEIGHTS[compact?.statusVisibility ?? ""] ?? 44;
  return dockOnTop
    ? `--pair-ssr-dock-top:48px;--pair-ssr-dock-bottom:0px;--pair-ssr-status-top:0px;--pair-ssr-status-bottom:${status}px;`
    : `--pair-ssr-dock-top:0px;--pair-ssr-dock-bottom:48px;--pair-ssr-status-top:${status}px;--pair-ssr-status-bottom:0px;`;
}
