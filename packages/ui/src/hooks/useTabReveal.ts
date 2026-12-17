/**
 * Listens for window "pair:reveal-anchor" CustomEvents so @/ui <Tabs>
 * auto-switches to reveal an anchored element inside an inactive tab panel.
 */
import { useEffect, useRef } from "react";

interface RevealDetail {
  tabId?: string;
  selector?: string;
}

function extractRevealDetail(event: Event): RevealDetail | null {
  const detail: unknown = Reflect.get(event, "detail");
  if (typeof detail !== "object" || detail === null) return null;
  const tabId: unknown = Reflect.get(detail, "tabId");
  const selector: unknown = Reflect.get(detail, "selector");
  return {
    tabId: typeof tabId === "string" && tabId.length > 0 ? tabId : undefined,
    selector:
      typeof selector === "string" && selector.length > 0
        ? selector
        : undefined,
  };
}

function findContainingTabId(
  selector: string,
  validIds: readonly string[],
): string | null {
  if (typeof document === "undefined") return null;
  let target: Element | null = null;
  try {
    target = document.querySelector(selector);
  } catch {
    return null;
  }
  if (!target) return null;
  let current: Element | null = target.closest("[data-pair-tab-id]");
  while (current) {
    const tabId = current.getAttribute("data-pair-tab-id");
    if (tabId && validIds.includes(tabId)) return tabId;
    current = current.parentElement?.closest("[data-pair-tab-id]") ?? null;
  }
  return null;
}

function resolveTargetTabId(
  detail: RevealDetail,
  validIds: readonly string[],
): string | null {
  if (detail.tabId && validIds.includes(detail.tabId)) return detail.tabId;
  if (detail.selector) {
    return findContainingTabId(detail.selector, validIds);
  }
  return null;
}

export function useTabReveal(
  validIds: readonly string[],
  onSelect: (id: string) => void,
): void {
  const stateRef = useRef({ validIds, onSelect });

  useEffect(() => {
    stateRef.current = { validIds, onSelect };
  }, [validIds, onSelect]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onReveal = (event: Event): void => {
      const detail = extractRevealDetail(event);
      if (!detail) return;
      const targetId = resolveTargetTabId(detail, stateRef.current.validIds);
      if (targetId) stateRef.current.onSelect(targetId);
    };
    window.addEventListener("pair:reveal-anchor", onReveal);
    return (): void => {
      window.removeEventListener("pair:reveal-anchor", onReveal);
    };
  }, []);
}
