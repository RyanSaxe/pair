/**
 * Unified WAAPI motion primitives shared by Pair sidebar navigation,
 * version timelines, and Work live updates.
 */
export const SHELL_MOTION_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

const trackedAnims = new WeakMap<Element, Animation>();
const trackedHeightAnims = new WeakMap<Element, Animation>();

export function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function cancelAnims(el: Element | null | undefined): void {
  if (!el || typeof el.getAnimations !== "function") return;
  for (const anim of el.getAnimations()) anim.cancel();
}

function clearTrackedAnim(el: Element): void {
  const prev = trackedAnims.get(el);
  if (!prev) return;
  prev.onfinish = null;
  prev.cancel();
  trackedAnims.delete(el);
}

function runTrackedAnim(
  el: HTMLElement,
  frames: Keyframe[],
  opts: { readonly duration: number; readonly onFinish: () => void },
): void {
  el.style.overflow = "hidden";
  const anim = el.animate(frames, {
    duration: opts.duration,
    easing: SHELL_MOTION_EASE,
  });
  trackedAnims.set(el, anim);
  anim.onfinish = (): void => {
    if (trackedAnims.get(el) !== anim) return;
    trackedAnims.delete(el);
    el.style.overflow = "";
    opts.onFinish();
  };
}

export function cancelHeightAnim(el: Element | null | undefined): void {
  if (!el) return;
  const prev = trackedHeightAnims.get(el);
  if (!prev) return;
  trackedHeightAnims.delete(el);
  prev.cancel();
  if (el instanceof HTMLElement) el.style.overflow = "";
}

export function animateSwapIn(
  el: Element | null | undefined,
  duration = 180,
): void {
  if (!el || prefersReducedMotion() || typeof el.animate !== "function") return;
  el.animate(
    [
      { opacity: 0, transform: "scale(0.88)" },
      { opacity: 1, transform: "scale(1)" },
    ],
    { duration, easing: SHELL_MOTION_EASE },
  );
}

export function animateHeightTransition(
  el: HTMLElement,
  range: {
    readonly fromH: number;
    readonly toH: number;
    readonly fadeIn?: boolean;
    readonly translateY?: number;
    readonly duration?: number;
  },
): void {
  if (typeof el.animate !== "function" || prefersReducedMotion()) return;
  cancelHeightAnim(el);
  el.style.overflow = "hidden";
  const from: Keyframe = {
    height: `${range.fromH}px`,
    ...(range.fadeIn ? { opacity: 0 } : {}),
    ...(range.translateY
      ? { transform: `translateY(${range.translateY}px)` }
      : {}),
  };
  const to: Keyframe = {
    height: `${range.toH}px`,
    ...(range.fadeIn ? { opacity: 1 } : {}),
    ...(range.translateY ? { transform: "translateY(0)" } : {}),
  };
  const anim = el.animate([from, to], {
    duration: range.duration ?? 220,
    easing: SHELL_MOTION_EASE,
  });
  trackedHeightAnims.set(el, anim);
  const restore = (): void => {
    if (trackedHeightAnims.get(el) !== anim) return;
    trackedHeightAnims.delete(el);
    el.style.overflow = "";
  };
  anim.addEventListener("finish", restore, { once: true });
  anim.addEventListener("cancel", restore, { once: true });
}

export function animateFlipY(
  el: Element | null,
  prevTop: number | null,
  opts: {
    readonly duration?: number;
    readonly minDelta?: number;
    readonly cancelPrior?: boolean;
  } = {},
): void {
  if (!el || prevTop === null || typeof el.animate !== "function") return;
  const deltaY = prevTop - el.getBoundingClientRect().top;
  if (Math.abs(deltaY) <= (opts.minDelta ?? 1)) return;
  if (opts.cancelPrior) cancelAnims(el);
  el.animate(
    [{ transform: `translateY(${deltaY}px)` }, { transform: "translateY(0)" }],
    { duration: opts.duration ?? 220, easing: SHELL_MOTION_EASE },
  );
}

export function animateAccentWash(
  el: Element | null,
  durationMs = 900,
  holdOffset = 0.25,
): void {
  if (!el || typeof el.animate !== "function") return;
  const bg = window.getComputedStyle(el).backgroundColor;
  el.animate(
    [
      { backgroundColor: "var(--accent-soft)" },
      { backgroundColor: "var(--accent-soft)", offset: holdOffset },
      { backgroundColor: bg },
    ],
    { duration: durationMs, easing: "ease-out" },
  );
}

function setZeroSpacing(frame: Keyframe): void {
  frame.paddingTop = "0px";
  frame.paddingBottom = "0px";
  frame.marginTop = "0px";
  frame.marginBottom = "0px";
}

function setComputedSpacing(frame: Keyframe, cs: CSSStyleDeclaration): void {
  frame.paddingTop = cs.paddingTop;
  frame.paddingBottom = cs.paddingBottom;
  frame.marginTop = cs.marginTop;
  frame.marginBottom = cs.marginBottom;
}

export function animateExpandIn(
  el: HTMLElement | null,
  opts: {
    readonly duration?: number;
    readonly includeSpacing?: boolean;
    readonly withWash?: boolean;
    readonly washDuration?: number;
    readonly washHold?: number;
    readonly washTarget?: Element | null;
  } = {},
): void {
  if (!el || typeof el.animate !== "function") return;
  cancelAnims(el);
  const fullH = el.getBoundingClientRect().height;
  if (fullH <= 0) return;
  const prevOverflow = el.style.overflow;
  el.style.overflow = "hidden";
  const from: Keyframe = {
    height: "0px",
    opacity: 0,
    transform: "translateY(-4px)",
  };
  const to: Keyframe = {
    height: `${fullH}px`,
    opacity: 1,
    transform: "translateY(0)",
  };
  if (opts.includeSpacing) {
    setZeroSpacing(from);
    setComputedSpacing(to, window.getComputedStyle(el));
  }
  const anim = el.animate([from, to], {
    duration: opts.duration ?? 220,
    easing: SHELL_MOTION_EASE,
  });
  const restore = (): void => {
    el.style.overflow = prevOverflow;
  };
  anim.addEventListener("finish", restore, { once: true });
  anim.addEventListener("cancel", restore, { once: true });
  if (opts.withWash) {
    animateAccentWash(opts.washTarget ?? el, opts.washDuration, opts.washHold);
  }
}

export function animateCollapseGhost(opts: {
  readonly clone: HTMLElement;
  readonly parent: Node;
  readonly beforeNode: Node | null;
  readonly prevHeight: number;
  readonly ghostAttr: string;
  readonly duration?: number;
  readonly includeSpacing?: boolean;
}): boolean {
  const { clone, parent, beforeNode, prevHeight } = opts;
  if (typeof clone.animate !== "function" || prevHeight <= 0) return false;
  clone.setAttribute(opts.ghostAttr, "1");
  clone.setAttribute("aria-hidden", "true");
  clone.style.cssText =
    "pointer-events:none;overflow:hidden;box-sizing:border-box";
  if (beforeNode && beforeNode.parentNode === parent) {
    parent.insertBefore(clone, beforeNode);
  } else {
    parent.appendChild(clone);
  }
  const from: Keyframe = { height: `${prevHeight}px`, opacity: 1 };
  const to: Keyframe = { height: "0px", opacity: 0 };
  if (opts.includeSpacing) {
    setComputedSpacing(from, window.getComputedStyle(clone));
    setZeroSpacing(to);
  }
  const anim = clone.animate([from, to], {
    duration: opts.duration ?? 200,
    easing: SHELL_MOTION_EASE,
  });
  const cleanup = (): void => clone.remove();
  anim.addEventListener("finish", cleanup, { once: true });
  anim.addEventListener("cancel", cleanup, { once: true });
  return true;
}

export function animateVersionListDisclosure(
  list: HTMLElement,
  open: boolean,
): void {
  clearTrackedAnim(list);
  if (typeof list.animate !== "function" || prefersReducedMotion()) {
    list.hidden = !open;
    list.style.overflow = "";
    return;
  }
  if (open) {
    list.hidden = false;
    runTrackedAnim(
      list,
      [
        { height: "0px", opacity: 0 },
        { height: `${list.scrollHeight}px`, opacity: 1 },
      ],
      { duration: 200, onFinish: () => {} },
    );
    return;
  }
  if (list.hidden) return;
  const startH = list.getBoundingClientRect().height;
  runTrackedAnim(
    list,
    [
      { height: `${startH}px`, opacity: 1 },
      { height: "0px", opacity: 0 },
    ],
    {
      duration: 180,
      onFinish: () => {
        list.hidden = true;
      },
    },
  );
}

export function animateDisclosureHeight(
  details: HTMLDetailsElement,
  summary: HTMLElement,
): boolean {
  if (typeof details.animate !== "function" || prefersReducedMotion()) {
    return false;
  }
  const startH = details.getBoundingClientRect().height;
  const shouldOpen =
    details.dataset.animating === "closing" ||
    (details.dataset.animating !== "opening" && !details.open);
  clearTrackedAnim(details);
  const cs = getComputedStyle(details);
  const borderY =
    (Number.parseFloat(cs.borderTopWidth) || 0) +
    (Number.parseFloat(cs.borderBottomWidth) || 0);
  if (shouldOpen) {
    details.open = true;
    details.dataset.animating = "opening";
    const endH = details.getBoundingClientRect().height;
    runTrackedAnim(
      details,
      [{ height: `${startH}px` }, { height: `${endH}px` }],
      {
        duration: 220,
        onFinish: () => {
          delete details.dataset.animating;
        },
      },
    );
    return true;
  }
  const endH = summary.getBoundingClientRect().height + borderY;
  details.dataset.animating = "closing";
  runTrackedAnim(
    details,
    [{ height: `${startH}px` }, { height: `${endH}px` }],
    {
      duration: 200,
      onFinish: () => {
        details.open = false;
        delete details.dataset.animating;
      },
    },
  );
  return true;
}
