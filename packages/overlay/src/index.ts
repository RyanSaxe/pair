import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export {
  countSendItems,
  formatSendBadgeCount,
  MAX_SEND_BADGE_COUNT,
  summarizeFeedback,
} from "./actions.ts";
export { isIgnoredElement, OVERLAY_HOST_ID } from "./chromeIgnore.ts";
export {
  computeSelectionBarPosition,
  MOBILE_SELECTION_BELOW_GAP_PX,
  SELECTION_BAR_HEIGHT_PX,
  type SelectionBarLayoutInput,
  type SelectionBarPosition,
  type SelectionBarRect,
} from "./selectionLayout.ts";
export {
  createDockActionRegistry,
  parseDockActionConfig,
  parseSettingsFieldConfig,
  parseSettingsSectionConfig,
  parseSettingsSections,
  type DockActionRegistry,
  type HostStatusMessage,
  type PairOverlayApi,
} from "./dockActions.ts";
export {
  DEFAULT_DESKTOP_PLACE,
  DEFAULT_MOBILE_PLACE,
  defaultDockPlace,
  type DockPlace,
} from "./hooks/useDockPosition.ts";
export {
  EDGE_PROBE_OFFSET_PX,
  EDGE_SAMPLE_COUNT,
  evaluateEdgeCandidate,
  MAX_EDGE_INSET_PX,
  measureSafeRect,
  MIN_EDGE_SPAN_RATIO,
  SCROLL_DEBOUNCE_MS,
  useSafeRect,
  type EdgeCandidateInput,
  type EdgeCandidateRect,
  type ViewportEdge,
} from "./hooks/useSafeRect.ts";
export {
  deriveCalmLiveStatus,
  DONE_PILL_DRAIN_MS,
  formatCalmElapsed,
  formatCalmMobileText,
  formatCalmPillText,
  groupRunsForDrawer,
  MAX_DRAWER_STEPS,
  msUntilNextMinuteBoundary,
  nextRunsMinuteBoundaryMs,
  type CalmElapsedFormat,
  type CalmRunSummary,
  type CalmStatusKind,
  type CalmStatusSummary,
} from "./state/calmStatus.ts";
export {
  computeDockVisibleLimit,
  computeOverflowMenuPosition,
  CORE_DOCK_VISIBLE_ICONS,
  DOCK_ICON_PRIORITIES,
  formatActionTip,
  formatAnswersCount,
  formatNotesCount,
  formatShortcutBadge,
  formatThreadsCount,
  HIGH_PRIORITY_HOST_THRESHOLD,
  MAX_DOCK_VISIBLE_ICONS,
  partitionByPriority,
  type OverflowMenuLayoutInput,
  type OverflowMenuLayoutResult,
} from "./state/dockPriority.ts";
export {
  countBellUnread,
  cycleUnreadNotification,
  groupThreadsByStatus,
  isOriginRelativeHref,
  parseNotificationListPayload,
  partitionNotifications,
  resolveHubBase,
  threadPreviewText,
  type CycleNotificationOptions,
  type GroupedThreads,
  type PartitionedNotifications,
} from "./state/notifications.ts";
export {
  collectNamespaces,
  parseSearchHitsPayload,
  parseSnippetHighlights,
  type SnippetSegment,
} from "./state/search.ts";
export { resolveArtifactsIndexUrl, resolveReplyBase } from "./transport.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const OVERLAY_DIST_DIR = path.resolve(HERE, "..", "dist");

export function readOverlayDistFile(relPath: string): Buffer | null {
  const normalized = path.posix.normalize(`/${relPath}`).slice(1);
  if (normalized.length === 0 || normalized.includes("..")) return null;
  const full = path.join(OVERLAY_DIST_DIR, normalized);
  if (!full.startsWith(OVERLAY_DIST_DIR)) return null;
  if (!existsSync(full)) return null;
  return readFileSync(full);
}

export function readOverlayManifest(): Record<string, string> {
  const raw = readOverlayDistFile("manifest.json");
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw.toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}
