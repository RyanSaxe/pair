/**
 * Shared document color-scheme detection (checking explicit attributes/classes,
 * computed page background luminance, and OS preference) and reactive
 * subscription used by both the Shadow DOM overlay and the opt-in @/ui kit.
 */

export type PageTheme = "light" | "dark";

const RGB_RE =
  /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i;

function parseAlpha(raw: string | undefined): number {
  if (!raw) return 1;
  if (raw.endsWith("%")) return Number.parseFloat(raw) / 100;
  return Number.parseFloat(raw);
}

function themeFromColor(bg: string): PageTheme | null {
  const match = RGB_RE.exec(bg.trim());
  if (!match) return null;
  const alpha = parseAlpha(match[4]);
  if (!Number.isFinite(alpha) || alpha < 0.5) return null;
  const r = Number.parseFloat(match[1] ?? "255");
  const g = Number.parseFloat(match[2] ?? "255");
  const b = Number.parseFloat(match[3] ?? "255");
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128 ? "dark" : "light";
}

function detectBackgroundTheme(): PageTheme | null {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return null;
  }
  for (const el of [document.body, document.documentElement]) {
    if (!el) continue;
    const found = themeFromColor(window.getComputedStyle(el).backgroundColor);
    if (found) return found;
  }
  return null;
}

function colorSchemeIncludesDark(raw: string | undefined): boolean {
  if (!raw) return false;
  return raw.toLowerCase().split(/\s+/).includes("dark");
}

function documentAllowsDarkColorScheme(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return false;
  }
  for (const el of [document.documentElement, document.body]) {
    if (!el) continue;
    if (colorSchemeIncludesDark(window.getComputedStyle(el).colorScheme)) {
      return true;
    }
  }
  return false;
}

function detectExplicitTheme(): PageTheme | null {
  const root = document.documentElement;
  const attr = root.getAttribute("data-theme")?.toLowerCase();
  if (attr === "dark" || root.classList.contains("dark")) return "dark";
  if (attr === "light" || root.classList.contains("light")) return "light";
  return null;
}

function prefersDarkMedia(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

export function detectDocumentTheme(): PageTheme {
  const explicit = detectExplicitTheme();
  if (explicit) return explicit;
  const bgTheme = detectBackgroundTheme();
  if (bgTheme) return bgTheme;
  if (!documentAllowsDarkColorScheme()) return "light";
  return prefersDarkMedia() ? "dark" : "light";
}

export function subscribeDocumentTheme(
  onChange: (theme: PageTheme) => void,
): () => void {
  const notify = (): void => onChange(detectDocumentTheme());
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", notify);
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "class", "style"],
  });
  if (document.body) {
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
  }
  return (): void => {
    mq.removeEventListener("change", notify);
    observer.disconnect();
  };
}
