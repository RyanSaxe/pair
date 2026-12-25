/**
 * HTTP-safe clipboard copy: `navigator.clipboard` on secure origins, then
 * `execCommand` through offscreen elements for phones on plain-HTTP LAN hubs.
 */
const OFFSCREEN_COPY_CSS =
  "position:fixed;top:0;left:0;width:2em;height:2em;padding:0;border:0;opacity:0.01;font-size:16px;user-select:text;";

function runExecCopy(text: string): boolean {
  let intercepted = false;
  const onCopy = (event: ClipboardEvent): void => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    intercepted = true;
  };
  document.addEventListener("copy", onCopy, true);
  try {
    return document.execCommand("copy") || intercepted;
  } finally {
    document.removeEventListener("copy", onCopy, true);
  }
}

function buildCopyElement(
  text: string,
  mode: "ios" | "textarea" | "span",
): HTMLElement {
  const el = document.createElement(mode === "span" ? "span" : "textarea");
  el.style.cssText =
    mode === "span"
      ? `${OFFSCREEN_COPY_CSS}white-space:pre;`
      : OFFSCREEN_COPY_CSS;
  if (el instanceof HTMLTextAreaElement) {
    el.value = text;
    if (mode === "ios") {
      el.textContent = text;
      el.setAttribute("readonly", "");
      el.contentEditable = "true";
    }
  } else {
    el.textContent = text;
    el.contentEditable = "true";
  }
  return el;
}

function copyViaOffscreen(
  text: string,
  container: ParentNode,
  mode: "ios" | "textarea" | "span",
): boolean {
  const el = buildCopyElement(text, mode);
  container.append(el);
  const sel = mode === "textarea" ? null : window.getSelection();
  try {
    if (el instanceof HTMLTextAreaElement) el.focus({ preventScroll: true });
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    if (el instanceof HTMLTextAreaElement) {
      if (mode === "textarea") el.select();
      el.setSelectionRange(0, text.length);
    }
    return runExecCopy(text);
  } catch {
    return false;
  } finally {
    sel?.removeAllRanges();
    el.remove();
  }
}

function execCommandCopy(text: string): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  const prev = document.activeElement;
  const shadow = prev instanceof HTMLElement ? prev.shadowRoot : null;
  const ok =
    copyViaOffscreen(text, document.body, "ios") ||
    copyViaOffscreen(text, document.body, "textarea") ||
    (shadow !== null && copyViaOffscreen(text, shadow, "textarea")) ||
    copyViaOffscreen(text, document.body, "span");
  if (prev instanceof HTMLElement && prev.isConnected) {
    prev.focus({ preventScroll: true });
  }
  return ok;
}

export async function copyTextSafely(text: string): Promise<boolean> {
  if (!text) return false;
  if (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  return execCommandCopy(text);
}
