/**
 * Shared clipboard copy hook for @/ui components with secure-context Clipboard
 * API, iOS 16px textarea fallback, Range selection fallback, and unmount-safe
 * timer cleanup.
 */
import { useCallback, useEffect, useRef, useState } from "react";

function copyWithRangeSelection(text: string): boolean {
  if (
    typeof document === "undefined" ||
    !document.body ||
    typeof window === "undefined"
  ) {
    return false;
  }
  const span = document.createElement("span");
  span.textContent = text;
  span.contentEditable = "true";
  span.style.cssText =
    "position:fixed;top:0;left:0;opacity:0;white-space:pre;user-select:text";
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

function copyWithTextareaFallback(text: string): boolean {
  if (typeof document === "undefined" || !document.body || text.length === 0) {
    return false;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.cssText =
    "position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px";
  document.body.append(textarea);
  let ok = false;
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    textarea.remove();
  }
  return ok || copyWithRangeSelection(text);
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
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
      return copyWithTextareaFallback(text);
    }
  }
  return copyWithTextareaFallback(text);
}

export function useCopyFeedback(resetMs = 1500): {
  readonly copied: boolean;
  readonly copy: (text: string) => void;
} {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const copy = useCallback(
    (text: string): void => {
      void copyTextToClipboard(text).then((ok) => {
        if (!ok || !mountedRef.current) return;
        setCopied(true);
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          if (mountedRef.current) setCopied(false);
        }, resetMs);
      });
    },
    [resetMs],
  );

  return { copied, copy };
}
