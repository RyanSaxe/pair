/**
 * HTTP-safe clipboard copy helper: uses navigator.clipboard.writeText in
 * secure contexts and falls back synchronously to document.execCommand("copy")
 * on non-HTTPS origins (such as LAN / Tailscale HTTP) without losing user
 * gesture activation, returning false whenever both fail so callers never
 * falsely claim text was copied.
 */

function runExecCommandWithClipboardData(
  text: string,
  triggerCopy: () => boolean,
): boolean {
  let intercepted = false;
  const onCopy = (event: ClipboardEvent): void => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    intercepted = true;
  };
  document.addEventListener("copy", onCopy, true);
  try {
    const ok = triggerCopy();
    return ok || intercepted;
  } finally {
    document.removeEventListener("copy", onCopy, true);
  }
}

function copyViaIosTextarea(text: string, container: ParentNode): boolean {
  const area = document.createElement("textarea");
  area.value = text;
  area.textContent = text;
  area.setAttribute("readonly", "");
  area.contentEditable = "true";
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.width = "2em";
  area.style.height = "2em";
  area.style.padding = "0";
  area.style.border = "0";
  area.style.opacity = "0.01";
  area.style.fontSize = "16px";
  area.style.userSelect = "text";
  container.append(area);
  const sel = window.getSelection();
  try {
    area.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(area);
    sel?.removeAllRanges();
    sel?.addRange(range);
    area.setSelectionRange(0, text.length);
    return runExecCommandWithClipboardData(text, () =>
      document.execCommand("copy"),
    );
  } catch {
    return false;
  } finally {
    sel?.removeAllRanges();
    area.remove();
  }
}

function copyViaTextarea(text: string, container: ParentNode): boolean {
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.width = "2em";
  area.style.height = "2em";
  area.style.padding = "0";
  area.style.border = "0";
  area.style.opacity = "0.01";
  area.style.fontSize = "16px";
  container.append(area);
  try {
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, text.length);
    return runExecCommandWithClipboardData(text, () =>
      document.execCommand("copy"),
    );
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
  span.style.opacity = "0.01";
  span.style.whiteSpace = "pre";
  span.style.userSelect = "text";
  document.body.append(span);
  const sel = window.getSelection();
  try {
    const range = document.createRange();
    range.selectNodeContents(span);
    sel?.removeAllRanges();
    sel?.addRange(range);
    return runExecCommandWithClipboardData(text, () =>
      document.execCommand("copy"),
    );
  } catch {
    return false;
  } finally {
    sel?.removeAllRanges();
    span.remove();
  }
}

function copyViaActiveShadow(
  text: string,
  prevActive: Element | null,
): boolean {
  if (!(prevActive instanceof HTMLElement) || prevActive.shadowRoot === null) {
    return false;
  }
  return copyViaTextarea(text, prevActive.shadowRoot);
}

function execCommandCopy(text: string): boolean {
  if (typeof document === "undefined" || !document.body || text.length === 0) {
    return false;
  }
  const prevActive = document.activeElement;
  const ok =
    copyViaIosTextarea(text, document.body) ||
    copyViaTextarea(text, document.body) ||
    copyViaActiveShadow(text, prevActive) ||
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
