/** Pointer capture that tolerates a pointer the browser already released. */

export function capturePointer(el: Element | null, pointerId: number): boolean {
  if (!el) return false;
  try {
    el.setPointerCapture(pointerId);
    return true;
  } catch {
    return false;
  }
}

export function releasePointer(el: Element | null, pointerId: number): void {
  if (!el) return;
  try {
    if (el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
  } catch {
    // Capture may already have been released by the browser
  }
}
