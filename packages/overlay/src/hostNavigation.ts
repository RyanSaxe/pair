/** Navigates the host page, preferring its own router over a full reload. */
import { OVERLAY_HOST_ID } from "./lib/dom.ts";

function notifyOverlayNavPending(pending: boolean): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("pair-overlay:nav-pending", { detail: { pending } }),
  );
}

export function tryHostNavigate(href: string): boolean {
  if (typeof window === "undefined") return false;
  notifyOverlayNavPending(true);
  return !window.dispatchEvent(
    new CustomEvent("pair-overlay:navigate", {
      detail: { href },
      cancelable: true,
    }),
  );
}

export function navigateHostOrAssign(href: string): void {
  if (typeof window === "undefined") return;
  if (!tryHostNavigate(href)) {
    notifyOverlayNavPending(true);
    window.location.assign(href);
  }
}

export function reloadLatestRevision(): void {
  const { pathname, search } = window.location;
  const artMatch = /^(\/a\/[^/]+)\/rev\/\d+(?:\/.*)?$/.exec(pathname);
  if (artMatch?.[1]) {
    window.location.assign(artMatch[1]);
    return;
  }
  const roundMatch = /^(\/[^/]+\/[^/]+)\/r\/\d+(\/.*)?$/.exec(pathname);
  if (roundMatch?.[1]) {
    const suffix = roundMatch[2] && roundMatch[2] !== "/" ? roundMatch[2] : "";
    window.location.assign(`${roundMatch[1]}${suffix}`);
    return;
  }
  const params = new URLSearchParams(search);
  if (params.has("rev")) {
    params.delete("rev");
    const qs = params.toString();
    window.location.assign(qs ? `${pathname}?${qs}` : pathname);
    return;
  }
  window.location.reload();
}

function normalizeUrlPathAndSearch(url: URL): string {
  const path =
    url.pathname.length > 1
      ? url.pathname.replace(/\/+$/, "") || "/"
      : url.pathname;
  return `${path}${url.search}`;
}

function isMatchingHostAnchor(
  el: Element,
  targetKey: string,
): el is HTMLAnchorElement {
  if (!(el instanceof HTMLAnchorElement)) return false;
  if (
    el.closest(`#${OVERLAY_HOST_ID}`) ||
    el.hasAttribute("download") ||
    (el.target && el.target !== "_self")
  ) {
    return false;
  }
  try {
    const linkUrl = new URL(el.href, window.location.origin);
    return (
      linkUrl.origin === window.location.origin &&
      normalizeUrlPathAndSearch(linkUrl) === targetKey
    );
  } catch {
    return false;
  }
}

function findMatchingHostNavLink(href: string): HTMLAnchorElement | null {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return null;
  }
  let target: URL;
  try {
    target = new URL(href, window.location.origin);
  } catch {
    return null;
  }
  if (target.origin !== window.location.origin) return null;
  const targetKey = normalizeUrlPathAndSearch(target);
  let fallback: HTMLAnchorElement | null = null;
  for (const el of Array.from(document.querySelectorAll("a[href]"))) {
    if (!isMatchingHostAnchor(el, targetKey)) continue;
    if (el.closest('nav, aside, [role="navigation"]')) return el;
    fallback ??= el;
  }
  return fallback;
}

export function tryInPlaceHostNavigation(href: string): {
  dispatched: boolean;
  prevented: boolean;
} {
  const match = findMatchingHostNavLink(href);
  if (!match) return { dispatched: false, prevented: false };
  const notCanceled = match.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 0,
    }),
  );
  return { dispatched: true, prevented: !notCanceled };
}
