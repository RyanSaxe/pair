/**
 * HTTP-safe clipboard copy helper: uses navigator.clipboard.writeText in
 * secure contexts and falls back synchronously to document.execCommand("copy")
 * on non-HTTPS origins (such as LAN / Tailscale HTTP) without losing user
 * gesture activation, returning false whenever both fail so callers never
 * falsely claim text was copied.
 */

function copyViaTextarea(text: string, container: ParentNode): boolean {
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.width = "1px";
  area.style.height = "1px";
  area.style.padding = "0";
  area.style.border = "0";
  area.style.opacity = "0";
  area.style.fontSize = "16px";
  container.append(area);
  try {
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

function copyViaRangeSelection(text: string): boolean {
  if (!document.body || typeof window === "undefined") return false;
  const span = document.createElement("span");
  span.textContent = text;
  span.contentEditable = "true";
  span.style.position = "fixed";
  span.style.top = "0";
  span.style.left = "0";
  span.style.opacity = "0";
  span.style.whiteSpace = "pre";
  span.style.userSelect = "text";
  document.body.append(span);
  const sel = window.getSelection();
  try {
    const range = document.createRange();
    range.selectNodeContents(span);
    sel?.removeAllRanges();
    sel?.addRange(range);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    sel?.removeAllRanges();
    span.remove();
  }
}

function execCommandCopy(text: string): boolean {
  if (typeof document === "undefined" || !document.body || text.length === 0) {
    return false;
  }
  const prevActive = document.activeElement;
  const ok =
    copyViaTextarea(text, document.body) ||
    (prevActive instanceof HTMLElement &&
      prevActive.shadowRoot !== null &&
      copyViaTextarea(text, prevActive.shadowRoot)) ||
    copyViaRangeSelection(text);
  if (prevActive instanceof HTMLElement && prevActive.isConnected) {
    prevActive.focus({ preventScroll: true });
  }
  return ok;
}

export async function copyTextSafely(text: string): Promise<boolean> {
  if (text.length === 0) return false;
  const canUseAsyncClipboard =
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.writeText === "function";
  if (canUseAsyncClipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  return execCommandCopy(text);
}
