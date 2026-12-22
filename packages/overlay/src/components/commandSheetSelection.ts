/**
 * Initial workbench item selection and view helpers for CommandSheet.
 */
import type { WorkbenchItem, WorkbenchView } from "../hooks/workbenchTypes.ts";
import type { SheetInitialTab } from "../state/surface.ts";

interface InitialTargetFilter {
  readonly initialThreadId?: string;
  readonly initialNotificationId?: string;
  readonly onlyUnresolvedThreads?: boolean;
}

function findInitialWorkbenchItem(
  items: readonly WorkbenchItem[],
  filter: InitialTargetFilter,
): WorkbenchItem | undefined {
  if (filter.initialThreadId) {
    return items.find(
      (item) =>
        item.kind === "thread" &&
        (!filter.onlyUnresolvedThreads || !item.resolved) &&
        item.threadId === filter.initialThreadId,
    );
  }
  if (filter.initialNotificationId) {
    return items.find(
      (item) =>
        item.kind === "notification" &&
        item.notification.id === filter.initialNotificationId,
    );
  }
  return undefined;
}

export function resolveSelectedWorkbenchItem(options: {
  visibleItems: readonly WorkbenchItem[];
  allItems?: readonly WorkbenchItem[];
  selectedKey: string | null;
  initialThreadId?: string;
  initialNotificationId?: string;
}): WorkbenchItem | null {
  const { visibleItems, allItems, selectedKey } = options;
  if (selectedKey) {
    const match =
      visibleItems.find((item) => item.key === selectedKey) ??
      allItems?.find((item) => item.key === selectedKey);
    if (match) return match;
  }
  return (
    findInitialWorkbenchItem(visibleItems, {
      initialThreadId: options.initialThreadId,
      initialNotificationId: options.initialNotificationId,
    }) ??
    visibleItems[0] ??
    null
  );
}

export function includeInitialThread(options: {
  visibleItems: readonly WorkbenchItem[];
  allItems: readonly WorkbenchItem[];
  effectiveView: WorkbenchView;
  initialThreadId?: string;
  initialNotificationId?: string;
}): readonly WorkbenchItem[] {
  const { visibleItems, allItems, effectiveView } = options;
  if (effectiveView !== "inbox") return visibleItems;
  const initial = findInitialWorkbenchItem(allItems, {
    initialThreadId: options.initialThreadId,
    initialNotificationId: options.initialNotificationId,
    onlyUnresolvedThreads: true,
  });
  if (!initial || visibleItems.some((item) => item.key === initial.key)) {
    return visibleItems;
  }
  return [initial, ...visibleItems];
}

export function resolveInitialWorkbenchView(
  initialTab: SheetInitialTab | undefined,
  initialThreadId: string | undefined,
): WorkbenchView {
  if (initialTab === "hubs") return "hubs";
  if (initialTab === "all") return "search";
  if (initialTab === "updates") return "inbox";
  return initialThreadId ? "inbox" : "search";
}

export function resolveInitialMobileView(
  initialThreadId?: string,
  initialNotificationId?: string,
): "list" | "detail" {
  return initialThreadId || initialNotificationId ? "detail" : "list";
}
