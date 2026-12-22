/**
 * Notification route filtering and safe relative navigation helpers shared by
 * overlay surface actions.
 */
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import {
  anchorMatchesRoute,
  currentNormalizedRoute,
  navigateHostOrAssign,
  normalizeRoutePath,
  parseOverlayHashTarget,
} from "./route.ts";
import { isOriginRelativeHref } from "./state/notifications.ts";

export function isSummaryOnlyNotification(item: NotificationItem): boolean {
  const href = item.href || "";
  if (href.includes("#proposal=")) return false;
  const target = parseOverlayHashTarget(href);
  return target?.kind !== "thread" && target?.kind !== "note";
}

export function navigateToNotification(item: NotificationItem): void {
  const target = isOriginRelativeHref(item.href)
    ? item.href
    : item.fallbackHref;
  if (isOriginRelativeHref(target)) navigateHostOrAssign(target);
}

export function isDifferentNotificationRoute(
  href: string,
  artifactId: string,
): boolean {
  const itemPath = href.split(/[?#]/, 1)[0] ?? "";
  return (
    Boolean(itemPath) &&
    normalizeRoutePath(itemPath, artifactId) !==
      currentNormalizedRoute(artifactId)
  );
}

function notificationTargetExistsOnRoute(
  item: NotificationItem,
  opts: {
    artifactId: string;
    currentRoute: string;
    notes: readonly Note[];
    threads: readonly Thread[];
  },
): boolean {
  const target = parseOverlayHashTarget(item.href);
  if (!target || target.kind === "element" || target.kind === "find") {
    return true;
  }
  if (target.kind === "thread") {
    const thread = opts.threads.find((t) => t.id === target.id);
    return (
      thread !== undefined &&
      anchorMatchesRoute(thread.anchor, opts.currentRoute, opts.artifactId)
    );
  }
  const note = opts.notes.find((n) => n.id === target.id);
  return (
    note !== undefined &&
    anchorMatchesRoute(note.anchor, opts.currentRoute, opts.artifactId)
  );
}

export function filterCurrentPageNotifications(
  notifications: readonly NotificationItem[],
  opts: {
    artifactId: string;
    currentRoute: string;
    notes: readonly Note[];
    threads: readonly Thread[];
  },
): NotificationItem[] {
  const curPath = normalizeRoutePath(opts.currentRoute, opts.artifactId);
  return notifications.filter((item) => {
    if (item.targetId !== opts.artifactId) return false;
    const itemPath = item.href.split(/[?#]/, 1)[0] ?? "";
    if (itemPath && normalizeRoutePath(itemPath, opts.artifactId) !== curPath) {
      return false;
    }
    return notificationTargetExistsOnRoute(item, opts);
  });
}
