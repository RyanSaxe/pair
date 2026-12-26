/**
 * Pre-warms read-only same-origin hub targets on hover or selection using
 * browser Speculation Rules (prerender in Chromium) with a `<link rel="prefetch">`
 * fallback, skipping proxied apps, API routes, and preview URLs.
 */

const SPECULATION_SCRIPT_ID = "__pair_speculation__";
const PREFETCH_LINK_ID = "__pair_prefetch__";

let lastPrewarmedUrl: string | null = null;

function isPrewarmableRoute(parsed: URL): boolean {
  if (parsed.origin !== window.location.origin) return false;
  const { pathname, search } = parsed;
  if (!pathname.startsWith("/s/") && !pathname.startsWith("/a/")) return false;
  if (
    search.includes("__pair_preview=1") ||
    search.includes("pair_preview=1")
  ) {
    return false;
  }
  return pathname !== window.location.pathname;
}

function resolvePrewarmPath(rawHref: string): string | null {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return null;
  }
  const trimmed = rawHref.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  try {
    const parsed = new URL(trimmed, window.location.origin);
    return isPrewarmableRoute(parsed)
      ? `${parsed.pathname}${parsed.search}`
      : null;
  } catch {
    return null;
  }
}

function supportsSpeculationRules(): boolean {
  return (
    typeof HTMLScriptElement !== "undefined" &&
    typeof HTMLScriptElement.supports === "function" &&
    HTMLScriptElement.supports("speculationrules")
  );
}

/** Pre-warms a same-origin read-only hub document before navigation lands. */
export function prewarmHubHref(rawHref: string): void {
  const target = resolvePrewarmPath(rawHref);
  if (!target || target === lastPrewarmedUrl) return;
  lastPrewarmedUrl = target;

  if (supportsSpeculationRules()) {
    document.getElementById(SPECULATION_SCRIPT_ID)?.remove();
    const script = document.createElement("script");
    script.id = SPECULATION_SCRIPT_ID;
    script.type = "speculationrules";
    script.textContent = JSON.stringify({
      prerender: [{ source: "list", urls: [target] }],
    });
    document.head.append(script);
    return;
  }

  const existing = document.getElementById(PREFETCH_LINK_ID);
  const link =
    existing instanceof HTMLLinkElement
      ? existing
      : document.createElement("link");
  if (link !== existing) {
    link.id = PREFETCH_LINK_ID;
    link.rel = "prefetch";
    link.as = "document";
    document.head.append(link);
  }
  if (link.getAttribute("href") !== target) {
    link.setAttribute("href", target);
  }
}
