import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export { countSendItems, formatSendBadgeCount } from "./actions.ts";
export { isIgnoredElement, OVERLAY_HOST_ID } from "./chromeIgnore.ts";
export {
  computeSelectionBarPosition,
  MOBILE_SELECTION_BELOW_GAP_PX,
  SELECTION_BAR_HEIGHT_PX,
} from "./selectionLayout.ts";
export {
  createDockActionRegistry,
  parseDockActionConfig,
  parseSettingsSectionConfig,
} from "./dockActions.ts";
export {
  DEFAULT_DESKTOP_PLACE,
  DEFAULT_MOBILE_PLACE,
  defaultDockPlace,
  resolveEffectiveDockPlace,
} from "./hooks/useDockPosition.ts";
export {
  evaluateEdgeCandidate,
  MAX_EDGE_INSET_PX,
} from "./hooks/useSafeRect.ts";
export {
  deriveCalmLiveStatus,
  DONE_PILL_DRAIN_MS,
  formatCalmElapsed,
  formatCalmMobileText,
  groupRunsForDrawer,
  MAX_DRAWER_STEPS,
  msUntilNextMinuteBoundary,
  nextRunsMinuteBoundaryMs,
} from "./state/calmStatus.ts";
export {
  computeDockVisibleLimit,
  computeOverflowMenuPosition,
  CORE_DOCK_VISIBLE_ICONS,
  DOCK_ICON_PRIORITIES,
  formatActionTip,
  formatAnswersCount,
  formatNotesCount,
  formatThreadsCount,
  MAX_DOCK_VISIBLE_ICONS,
  partitionByPriority,
} from "./state/dockPriority.ts";
export {
  countUnifiedInboxItems,
  cycleUnreadNotification,
  isOriginRelativeHref,
  notificationMatchesThread,
  resolveHubBase,
} from "./state/notifications.ts";
export {
  collectNamespaces,
  parsePinnedIdsPayload,
  parseSnippetHighlights,
} from "./state/search.ts";
export {
  createDelayedSendQueue,
  DELAYED_SEND_MS,
} from "./state/delayedSend.ts";
export {
  applyNamespaceCompletion,
  detectNamespaceCompletion,
  parseInboxLocationParams,
  parseWorkbenchQuery,
} from "./state/workbenchQuery.ts";
export { sortWorkbenchItems } from "./hooks/useWorkbenchData.ts";
export {
  isWaitingOnYouMessages,
  pickNextUnreadOrWaitingTarget,
} from "./state/threadCycle.ts";
export {
  buildRowSubline,
  formatCompactAge,
  getWorkbenchItemPinDocId,
  groupWorkbenchListSections,
  isNeedsAnswerItem,
  isWaitingOnYouItem,
  isWorkbenchItemPinned,
  resolveNotificationTypeLabel,
  resolveThreadTypeLabel,
  summarizeUnifiedThreads,
} from "./hooks/workbenchTypes.ts";
export {
  anchorMatchesRoute,
  appendInboxThreadQuery,
  parseOverlayHashTarget,
  resolveAnchorRoute,
} from "./route.ts";
export {
  resolveArtifactsIndexUrl,
  resolveReplyBase,
  resolveTargetApiBase,
} from "./transport.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OVERLAY_DIST_DIR = path.resolve(HERE, "..", "dist");

export function readOverlayDistFile(relPath: string): Buffer | null {
  const normalized = path.posix.normalize(`/${relPath}`).slice(1);
  if (normalized.length === 0 || normalized.includes("..")) return null;
  const full = path.join(OVERLAY_DIST_DIR, normalized);
  if (!full.startsWith(OVERLAY_DIST_DIR)) return null;
  if (!existsSync(full)) return null;
  return readFileSync(full);
}
