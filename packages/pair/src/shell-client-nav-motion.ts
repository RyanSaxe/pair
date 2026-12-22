/**
 * Client-side in-place reconciliation and smooth open-space motion for the
 * Pair sidebar nav (`#pairNav`) and Round popover (`popMap.round`).
 *
 * Implements the settled Motion 1 Option A design: newly published or pending
 * pages open space smoothly (`height: 0 -> fullH`, 200ms ease-out), rows below
 * glide via FLIP, pending-to-published transitions flash a calm accent wash,
 * and rapid bursts cancel prior animations cleanly with full
 * `prefers-reduced-motion: reduce` bypass.
 */
export const SHELL_CLIENT_NAV_MOTION_SCRIPT = `
  const NAV_MOTION_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
  const NAV_ENTER_MS = 200;
  const NAV_EXIT_MS = 180;

  function prefersReducedNavMotion() {
    return Boolean(
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  function navChildKey(el) {
    if (!(el instanceof HTMLElement)) return "";
    if (el.classList.contains("pair-nav-sep")) return "sep";
    const link = el.matches("a.pair-nav-item")
      ? el
      : el.querySelector("a.pair-nav-item");
    const href = link ? link.getAttribute("href") || "" : "";
    if (!href) return "";
    try {
      return "path:" + new URL(href, window.location.origin).pathname;
    } catch {
      return "path:" + href;
    }
  }

  function navChildPageId(el) {
    const link = el.matches("a.pair-nav-item")
      ? el
      : el.querySelector("a.pair-nav-item");
    return link ? link.getAttribute("data-page-id") || "" : "";
  }

  function navChildIsPending(el) {
    const link = el.matches("a.pair-nav-item")
      ? el
      : el.querySelector("a.pair-nav-item");
    return Boolean(link && link.classList.contains("is-pending"));
  }

  function cancelElementAnims(el) {
    if (!el || typeof el.getAnimations !== "function") return;
    for (const anim of el.getAnimations()) {
      anim.cancel();
    }
  }

  function clearNavExitGhosts(container) {
    if (!container) return;
    for (const ghost of container.querySelectorAll("[data-nav-exit-ghost]")) {
      cancelElementAnims(ghost);
      ghost.remove();
    }
  }

  function animateNavOpenSpace(el, withWash) {
    if (!el || typeof el.animate !== "function") return;
    cancelElementAnims(el);
    const fullH = el.getBoundingClientRect().height;
    if (fullH <= 0) return;
    const prevOverflow = el.style.overflow;
    el.style.overflow = "hidden";
    const anim = el.animate(
      [
        { height: "0px", opacity: 0, transform: "translateY(-4px)" },
        { height: fullH + "px", opacity: 1, transform: "translateY(0)" },
      ],
      { duration: NAV_ENTER_MS, easing: NAV_MOTION_EASE }
    );
    const restore = () => {
      el.style.overflow = prevOverflow;
    };
    anim.addEventListener("finish", restore, { once: true });
    anim.addEventListener("cancel", restore, { once: true });
    if (withWash) animateNavAccentWash(el);
  }

  function animateNavAccentWash(el) {
    if (!el || typeof el.animate !== "function") return;
    const target = el.matches("a.pair-nav-item")
      ? el
      : el.querySelector(".pair-nav-row") || el;
    const cs = window.getComputedStyle(target);
    target.animate(
      [
        { backgroundColor: "var(--accent-soft)" },
        { backgroundColor: "var(--accent-soft)", offset: 0.28 },
        { backgroundColor: cs.backgroundColor },
      ],
      { duration: 850, easing: "ease-out" }
    );
  }

  function animateNavFlip(el, prevTop) {
    if (!el || prevTop === null || typeof el.animate !== "function") return;
    const nextTop = el.getBoundingClientRect().top;
    const deltaY = prevTop - nextTop;
    if (Math.abs(deltaY) <= 0.5) return;
    cancelElementAnims(el);
    el.animate(
      [
        { transform: "translateY(" + deltaY + "px)" },
        { transform: "translateY(0)" },
      ],
      { duration: NAV_ENTER_MS, easing: NAV_MOTION_EASE }
    );
  }

  function animateNavExitGhost(clone, parent, beforeNode, prevHeight) {
    if (!clone || !parent || typeof clone.animate !== "function" || prevHeight <= 0) {
      return false;
    }
    clone.setAttribute("data-nav-exit-ghost", "1");
    clone.setAttribute("aria-hidden", "true");
    clone.style.pointerEvents = "none";
    clone.style.overflow = "hidden";
    if (beforeNode && beforeNode.parentNode === parent) {
      parent.insertBefore(clone, beforeNode);
    } else {
      parent.appendChild(clone);
    }
    const anim = clone.animate(
      [
        { height: prevHeight + "px", opacity: 1 },
        { height: "0px", opacity: 0 },
      ],
      { duration: NAV_EXIT_MS, easing: NAV_MOTION_EASE }
    );
    const cleanup = () => {
      if (clone.parentNode) clone.remove();
    };
    anim.addEventListener("finish", cleanup, { once: true });
    anim.addEventListener("cancel", cleanup, { once: true });
    return true;
  }

  function syncNavChildInPlace(existing, incoming) {
    if (existing.tagName !== incoming.tagName) return false;
    if (existing.classList.contains("pair-nav-sep")) return true;
    const prevVersBtn = existing.querySelector(".pair-nav-ver");
    const prevVersList = existing.querySelector(".pair-nav-vers");
    const hadVers =
      prevVersBtn instanceof HTMLElement && prevVersList instanceof HTMLElement;
    const wasExpanded =
      hadVers &&
      prevVersBtn.getAttribute("aria-expanded") === "true" &&
      !prevVersList.hidden;
    const prevWasCurrent =
      existing.querySelector(".pair-nav-row.is-current") !== null;
    const nextIsCurrent =
      incoming.querySelector(".pair-nav-row.is-current") !== null;

    existing.className = incoming.className;
    for (const attr of Array.from(existing.attributes)) {
      if (attr.name === "class" || attr.name === "style" || attr.name === "aria-current") continue;
      if (!incoming.hasAttribute(attr.name)) existing.removeAttribute(attr.name);
    }
    for (const attr of Array.from(incoming.attributes)) {
      if (attr.name === "class" || attr.name === "style") continue;
      existing.setAttribute(attr.name, attr.value);
    }
    if (existing.innerHTML !== incoming.innerHTML) {
      existing.innerHTML = incoming.innerHTML;
    }
    if (hadVers && !(!prevWasCurrent && nextIsCurrent)) {
      const nextBtn = existing.querySelector(".pair-nav-ver");
      const nextList = existing.querySelector(".pair-nav-vers");
      if (nextBtn instanceof HTMLElement && nextList instanceof HTMLElement) {
        nextBtn.setAttribute("aria-expanded", wasExpanded ? "true" : "false");
        nextList.hidden = !wasExpanded;
      }
    }
    return true;
  }

  function patchNavChromeSmooth(navEl, nextHtml) {
    if (!navEl || typeof nextHtml !== "string") return;
    clearNavExitGhosts(navEl);
    if (prefersReducedNavMotion() || navEl.children.length === 0) {
      navEl.innerHTML = nextHtml;
      return;
    }

    const tpl = document.createElement("template");
    tpl.innerHTML = nextHtml;
    const incomingChildren = Array.from(tpl.content.children).filter(
      (n) => n instanceof HTMLElement
    );
    const existingChildren = Array.from(navEl.children).filter(
      (n) => n instanceof HTMLElement
    );

    const existingByKey = new Map();
    const prevMeta = new Map();
    existingChildren.forEach((el, index) => {
      cancelElementAnims(el);
      const key = navChildKey(el);
      if (!key) return;
      existingByKey.set(key, el);
      const rect = el.getBoundingClientRect();
      prevMeta.set(key, {
        index,
        top: rect.top,
        height: rect.height,
        pending: navChildIsPending(el),
        pageId: navChildPageId(el),
        clone: el.cloneNode(true),
      });
    });

    const incomingKeys = new Set();
    let sharedPages = 0;
    for (const inc of incomingChildren) {
      const key = navChildKey(inc);
      if (!key) continue;
      incomingKeys.add(key);
      if (key !== "sep" && existingByKey.has(key)) sharedPages += 1;
    }

    // Round switch or complete rebuild: swap cleanly without cross-round ghosts.
    if (sharedPages === 0) {
      navEl.innerHTML = nextHtml;
      return;
    }

    const addedNodes = [];
    const publishedNodes = [];
    const surviving = [];
    const orderedNodes = [];

    for (const inc of incomingChildren) {
      const key = navChildKey(inc);
      const existing = key ? existingByKey.get(key) : null;
      if (existing && syncNavChildInPlace(existing, inc)) {
        const meta = prevMeta.get(key);
        if (meta && meta.pending && !navChildIsPending(existing)) {
          publishedNodes.push(existing);
        }
        surviving.push({ node: existing, key });
        orderedNodes.push(existing);
      } else {
        const clone = inc.cloneNode(true);
        orderedNodes.push(clone);
        if (existing) {
          // Upgraded in place (e.g. single-rev <a> -> multi-rev .pair-nav-group):
          // replace cleanly without open-from-0px jitter.
          surviving.push({ node: clone, key });
        } else if (key && key !== "sep") {
          addedNodes.push(clone);
        }
      }
    }

    const removed = [];
    for (const [key, meta] of prevMeta.entries()) {
      if (!incomingKeys.has(key) && key !== "sep") {
        removed.push(meta);
      }
    }

    // Apply DOM order in place (preserves existing nodes without teardown).
    for (let i = 0; i < orderedNodes.length; i += 1) {
      const node = orderedNodes[i];
      const currentAtI = navEl.children[i] || null;
      if (currentAtI !== node) {
        navEl.insertBefore(node, currentAtI);
      }
    }
    while (navEl.children.length > orderedNodes.length) {
      const last = navEl.lastElementChild;
      if (!last) break;
      last.remove();
    }

    let usedExitGhost = false;
    for (const meta of removed) {
      const beforeNode = orderedNodes[meta.index] || null;
      if (animateNavExitGhost(meta.clone, navEl, beforeNode, meta.height)) {
        usedExitGhost = true;
      }
    }

    for (const node of addedNodes) {
      animateNavOpenSpace(node, true);
    }
    for (const node of publishedNodes) {
      animateNavAccentWash(node);
    }
    if (!usedExitGhost && addedNodes.length === 0) {
      for (const entry of surviving) {
        const meta = prevMeta.get(entry.key);
        if (meta) animateNavFlip(entry.node, meta.top);
      }
    }
  }

  function patchRoundPopSmooth(roundPop, nextHtml) {
    if (!roundPop || typeof nextHtml !== "string") return;
    clearNavExitGhosts(roundPop);
    if (roundPop.hidden || prefersReducedNavMotion() || roundPop.children.length === 0) {
      roundPop.innerHTML = nextHtml;
      return;
    }
    const prevTops = new Map();
    for (const row of roundPop.querySelectorAll("a[href]")) {
      const href = row.getAttribute("href") || "";
      if (href) prevTops.set(href, row.getBoundingClientRect().top);
    }
    roundPop.innerHTML = nextHtml;
    for (const row of roundPop.querySelectorAll("a[href]")) {
      const href = row.getAttribute("href") || "";
      if (!href) continue;
      if (!prevTops.has(href)) {
        animateNavOpenSpace(row, true);
      } else {
        animateNavFlip(row, prevTops.get(href));
      }
    }
  }
`;
