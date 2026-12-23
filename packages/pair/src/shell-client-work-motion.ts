/**
 * Client-side FLIP and smooth enter/exit transitions for live SSE updates on
 * the Work page (`/s/:id/work`), so newly started runs, completed items, and
 * state-changing proposal cards glide smoothly instead of snapping on innerHTML.
 */
export const SHELL_CLIENT_WORK_MOTION_SCRIPT = `
  const SHELL_MOTION_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
  const WORK_ENTER_MS = 220;
  const WORK_EXIT_MS = 200;

  function prefersReducedShellMotion() {
    return Boolean(
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  function cancelElementAnims(el) {
    if (!el || typeof el.getAnimations !== "function") return;
    for (const anim of el.getAnimations()) {
      anim.cancel();
    }
  }

  function animateShellFlipY(el, prevTop, opts) {
    if (!el || prevTop === null || typeof el.animate !== "function") return;
    const nextTop = el.getBoundingClientRect().top;
    const deltaY = prevTop - nextTop;
    const minDelta = opts && typeof opts.minDelta === "number" ? opts.minDelta : 1;
    if (Math.abs(deltaY) <= minDelta) return;
    if (opts && opts.cancelPrior) cancelElementAnims(el);
    el.animate(
      [
        { transform: "translateY(" + deltaY + "px)" },
        { transform: "translateY(0)" },
      ],
      {
        duration: (opts && opts.duration) || WORK_ENTER_MS,
        easing: SHELL_MOTION_EASE,
      }
    );
  }

  function animateShellAccentWash(el, durationMs, holdOffset) {
    if (!el || typeof el.animate !== "function") return;
    const cs = window.getComputedStyle(el);
    el.animate(
      [
        { backgroundColor: "var(--accent-soft)" },
        { backgroundColor: "var(--accent-soft)", offset: holdOffset || 0.25 },
        { backgroundColor: cs.backgroundColor },
      ],
      { duration: durationMs || 900, easing: "ease-out" }
    );
  }

  function workProgRowKey(row) {
    const pageId = row.getAttribute("data-page-id");
    if (pageId) return "page:" + pageId;
    const title = row.querySelector(".pair-prog-title");
    return "row:" + (title ? title.textContent.trim() : row.textContent.trim());
  }

  function clearWorkMotionGhosts(docEl) {
    if (!docEl) return;
    for (const ghost of docEl.querySelectorAll("[data-work-exit-ghost]")) {
      ghost.remove();
    }
  }

  function snapshotWorkLiveMotion(docEl) {
    if (!docEl || prefersReducedShellMotion()) return null;
    const tabsWrap = docEl.querySelector("[data-work-tabs-wrap]");
    if (!tabsWrap) return null;
    clearWorkMotionGhosts(docEl);

    const roundEl = docEl.querySelector("[data-round-progress]");
    let roundCard = null;
    if (roundEl) {
      const rect = roundEl.getBoundingClientRect();
      const rowMap = new Map();
      for (const row of roundEl.querySelectorAll(".pair-prog-row")) {
        const rRect = row.getBoundingClientRect();
        const noteEl = row.querySelector(".pair-prog-note");
        rowMap.set(workProgRowKey(row), {
          top: rRect.top,
          height: rRect.height,
          state: row.getAttribute("data-state") || "",
          noteText: noteEl ? noteEl.textContent.trim() : "",
        });
      }
      roundCard = {
        top: rect.top,
        height: rect.height,
        open: Boolean(roundEl.open),
        rowMap,
        clone: roundEl.cloneNode(true),
      };
    }

    const summaryEl = docEl.querySelector(".pair-round-summary");
    const summaryTop = summaryEl ? summaryEl.getBoundingClientRect().top : null;
    const tabsWrapTop = tabsWrap.getBoundingClientRect().top;

    const proposals = new Map();
    const visibleCards = Array.from(
      docEl.querySelectorAll("[data-work-cards] [data-proposal]:not([hidden])")
    );
    visibleCards.forEach((card, index) => {
      const id = card.getAttribute("data-proposal");
      if (!id) return;
      const rect = card.getBoundingClientRect();
      proposals.set(id, {
        index,
        top: rect.top,
        height: rect.height,
        clone: card.cloneNode(true),
      });
    });

    return {
      activeTab: tabsWrap.getAttribute("data-work-active-tab") || "",
      roundCard,
      summaryTop,
      tabsWrapTop,
      proposals,
    };
  }

  function animateFlipY(el, prevTop) {
    animateShellFlipY(el, prevTop, { duration: WORK_ENTER_MS, minDelta: 1 });
  }

  function animateExpandIn(el, withWash) {
    if (!el || typeof el.animate !== "function") return;
    const fullH = el.getBoundingClientRect().height;
    if (fullH <= 0) return;
    const cs = window.getComputedStyle(el);
    const prevOverflow = el.style.overflow;
    el.style.overflow = "hidden";
    const anim = el.animate(
      [
        {
          height: "0px",
          paddingTop: "0px",
          paddingBottom: "0px",
          marginTop: "0px",
          marginBottom: "0px",
          opacity: 0,
          transform: "translateY(-4px)",
        },
        {
          height: fullH + "px",
          paddingTop: cs.paddingTop,
          paddingBottom: cs.paddingBottom,
          marginTop: cs.marginTop,
          marginBottom: cs.marginBottom,
          opacity: 1,
          transform: "translateY(0)",
        },
      ],
      { duration: WORK_ENTER_MS, easing: SHELL_MOTION_EASE }
    );
    const restore = () => {
      el.style.overflow = prevOverflow;
    };
    anim.addEventListener("finish", restore, { once: true });
    anim.addEventListener("cancel", restore, { once: true });

    if (withWash) {
      animateShellAccentWash(el, 900, 0.25);
    }
  }

  function animateCollapseGhost(clone, parent, beforeNode, prevHeight) {
    if (!clone || !parent || typeof clone.animate !== "function" || prevHeight <= 0) {
      return false;
    }
    clone.setAttribute("data-work-exit-ghost", "1");
    clone.setAttribute("aria-hidden", "true");
    clone.style.pointerEvents = "none";
    clone.style.overflow = "hidden";
    clone.style.boxSizing = "border-box";
    if (beforeNode && beforeNode.parentNode === parent) {
      parent.insertBefore(clone, beforeNode);
    } else {
      parent.appendChild(clone);
    }
    const cs = window.getComputedStyle(clone);
    const anim = clone.animate(
      [
        {
          height: prevHeight + "px",
          paddingTop: cs.paddingTop,
          paddingBottom: cs.paddingBottom,
          marginTop: cs.marginTop,
          marginBottom: cs.marginBottom,
          opacity: 1,
        },
        {
          height: "0px",
          paddingTop: "0px",
          paddingBottom: "0px",
          marginTop: "0px",
          marginBottom: "0px",
          opacity: 0,
        },
      ],
      { duration: WORK_EXIT_MS, easing: SHELL_MOTION_EASE }
    );
    const cleanup = () => {
      if (clone.parentNode) clone.remove();
    };
    anim.addEventListener("finish", cleanup, { once: true });
    anim.addEventListener("cancel", cleanup, { once: true });
    return true;
  }

  function animateWorkRoundCard(docEl, snap, nextRoundEl) {
    let usedRoundExitGhost = false;
    if (!snap.roundCard && nextRoundEl) {
      animateExpandIn(nextRoundEl, true);
      return usedRoundExitGhost;
    }
    if (snap.roundCard && !nextRoundEl) {
      const progressBox = docEl.querySelector(".pair-work-progress");
      const tabsWrap = docEl.querySelector("[data-work-tabs-wrap]");
      if (progressBox) {
        usedRoundExitGhost = animateCollapseGhost(
          snap.roundCard.clone,
          progressBox,
          progressBox.firstChild,
          snap.roundCard.height
        );
      } else if (tabsWrap && tabsWrap.parentNode) {
        usedRoundExitGhost = animateCollapseGhost(
          snap.roundCard.clone,
          tabsWrap.parentNode,
          tabsWrap,
          snap.roundCard.height
        );
      }
      return usedRoundExitGhost;
    }
    if (snap.roundCard && nextRoundEl) {
      const nextRect = nextRoundEl.getBoundingClientRect();
      if (Math.abs(nextRect.height - snap.roundCard.height) > 1) {
        const prevOverflow = nextRoundEl.style.overflow;
        nextRoundEl.style.overflow = "hidden";
        const anim = nextRoundEl.animate(
          [
            { height: snap.roundCard.height + "px" },
            { height: nextRect.height + "px" },
          ],
          { duration: WORK_ENTER_MS, easing: WORK_EASE }
        );
        const restore = () => {
          nextRoundEl.style.overflow = prevOverflow;
        };
        anim.addEventListener("finish", restore, { once: true });
        anim.addEventListener("cancel", restore, { once: true });
      }
      if (nextRoundEl.open) {
        for (const row of nextRoundEl.querySelectorAll(".pair-prog-row")) {
          const prevRow = snap.roundCard.rowMap.get(workProgRowKey(row));
          if (!prevRow) {
            animateExpandIn(row, true);
          } else {
            animateFlipY(row, prevRow.top);
            const noteEl = row.querySelector(".pair-prog-note");
            const nextNote = noteEl ? noteEl.textContent.trim() : "";
            if (
              noteEl &&
              nextNote &&
              nextNote !== prevRow.noteText &&
              typeof noteEl.animate === "function"
            ) {
              noteEl.animate(
                [
                  { opacity: 0.25, transform: "translateY(3px)" },
                  { opacity: 1, transform: "translateY(0)" },
                ],
                { duration: 180, easing: WORK_EASE }
              );
            }
          }
        }
      }
    }
    return usedRoundExitGhost;
  }

  function animateWorkLiveMotion(docEl, snap) {
    if (!docEl || !snap || prefersReducedShellMotion()) return;
    const tabsWrap = docEl.querySelector("[data-work-tabs-wrap]");
    if (!tabsWrap) return;

    const nextRoundEl = docEl.querySelector("[data-round-progress]");
    const usedRoundExitGhost = animateWorkRoundCard(docEl, snap, nextRoundEl);

    if (!usedRoundExitGhost) {
      animateFlipY(docEl.querySelector(".pair-round-summary"), snap.summaryTop);
      animateFlipY(tabsWrap, snap.tabsWrapTop);
    }

    const nextTab = tabsWrap.getAttribute("data-work-active-tab") || "";
    if (nextTab !== snap.activeTab) return;

    const cardsBox = docEl.querySelector("[data-work-cards]");
    if (!cardsBox) return;
    const nextVisibleCards = Array.from(
      cardsBox.querySelectorAll("[data-proposal]:not([hidden])")
    );
    const nextIds = new Set();
    for (const card of nextVisibleCards) {
      const id = card.getAttribute("data-proposal");
      if (id) nextIds.add(id);
    }

    let insertedCardExitGhost = false;
    for (const [id, info] of snap.proposals.entries()) {
      if (nextIds.has(id)) continue;
      const beforeNode = nextVisibleCards[info.index] || cardsBox.querySelector("[data-work-empty]");
      if (animateCollapseGhost(info.clone, cardsBox, beforeNode, info.height)) {
        insertedCardExitGhost = true;
      }
    }

    for (const card of nextVisibleCards) {
      const id = card.getAttribute("data-proposal");
      if (!id) continue;
      const prev = snap.proposals.get(id);
      if (!prev) {
        animateExpandIn(card, true);
      } else if (!insertedCardExitGhost && !usedRoundExitGhost) {
        animateFlipY(card, prev.top);
      }
    }
  }
`;
