export const SHELL_CLIENT_EDGES_SCRIPT = `
  /* Bounded centered frame draggable edge grips (pair 0.6.3) */
  const pageEdge = {
    key: "pair:page-width",
    variable: "--page-width",
    rest: 1160,
  };
  const sidebarEdge = {
    key: "pair:sidebar-width",
    variable: "--sidebar-saved",
    rest: 224,
  };
  const SIDEBAR_WIDEST = 400;
  const SNAP_PX = 24;
  const TAB_ROOM_PX = 6;

  function clamped(width, min, max) {
    return Math.min(max, Math.max(min, Math.round(width)));
  }

  function pageWidthAt(x, windowWidth) {
    if (x <= SNAP_PX || x >= windowWidth - SNAP_PX) return windowWidth;
    return clamped(2 * Math.abs(x - windowWidth / 2), pageEdge.rest, windowWidth);
  }

  function sidebarWidthAt(x, bodyLeft) {
    return clamped(x - bodyLeft, sidebarEdge.rest, SIDEBAR_WIDEST);
  }

  function savedPageWidth() {
    try {
      const value = Number(window.localStorage.getItem(pageEdge.key));
      return Number.isInteger(value) && value >= pageEdge.rest + 1 ? value : null;
    } catch {
      return null;
    }
  }

  function saveEdgeWidth(edge, width) {
    try {
      if (width === edge.rest) window.localStorage.removeItem(edge.key);
      else window.localStorage.setItem(edge.key, String(width));
    } catch {}
  }

  function applyEdgeWidth(edge, width) {
    if (width === edge.rest) root.style.removeProperty(edge.variable);
    else root.style.setProperty(edge.variable, width + "px");
  }

  function keepPlace() {
    const middle = window.innerHeight / 2;
    const tsxPage = document.querySelector("#__pair_tsx_root__ .pk-page");
    const blocks = tsxPage
      ? Array.from(tsxPage.children)
      : Array.from(document.querySelectorAll(".pair-doc > *"));
    const block = blocks.find(
      (child) => child.getBoundingClientRect().bottom > middle,
    );
    if (!block) return () => {};
    const top = block.getBoundingClientRect().top;
    return () => {
      const delta = block.getBoundingClientRect().top - top;
      const pane = document.querySelector(".pair-scroll");
      if (pane instanceof HTMLElement) {
        const oy = window.getComputedStyle(pane).overflowY;
        if (oy === "auto" || oy === "scroll") {
          pane.scrollTop += delta;
          return;
        }
      }
      window.scrollBy(0, delta);
    };
  }

  function installGrip(grip, options) {
    if (!grip) return;
    const { kind, edge, widthAt, setWidth } = options;
    grip.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      let captured = false;
      try {
        grip.setPointerCapture(event.pointerId);
        captured = true;
      } catch {
        // Fall back to window listeners if pointer capture fails.
      }
      grip.classList.add("active");
      root.dataset.edgeDrag = kind;
      let width = null;
      let ended = false;
      const restore = keepPlace();
      const move = (moveEvent) => {
        if (width === null && moveEvent.clientX === event.clientX) return;
        width = widthAt(moveEvent.clientX);
        setWidth(width);
        restore();
      };
      const finish = () => {
        if (ended) return;
        ended = true;
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("lostpointercapture", finish);
        grip.removeEventListener("pointercancel", finish);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        window.removeEventListener("blur", finish);
        grip.classList.remove("active");
        delete root.dataset.edgeDrag;
        if (width !== null) saveEdgeWidth(edge, width);
      };
      if (captured) {
        grip.addEventListener("pointermove", move);
        grip.addEventListener("lostpointercapture", finish, { once: true });
        grip.addEventListener("pointercancel", finish, { once: true });
      } else {
        window.addEventListener("pointermove", move);
      }
      window.addEventListener("pointerup", finish, { once: true });
      window.addEventListener("pointercancel", finish, { once: true });
      window.addEventListener("blur", finish, { once: true });
    });
    grip.addEventListener("dblclick", () => {
      const restore = keepPlace();
      root.dataset.edgeDrag = kind;
      setWidth(edge.rest);
      root.getBoundingClientRect();
      restore();
      delete root.dataset.edgeDrag;
      saveEdgeWidth(edge, edge.rest);
    });
  }

  function installEdges() {
    let pageWidth = savedPageWidth() ?? pageEdge.rest;
    const syncFull = () => {
      root.toggleAttribute(
        "data-page-full",
        window.innerWidth - pageWidth < TAB_ROOM_PX,
      );
    };
    const setPageWidth = (width) => {
      pageWidth = width;
      applyEdgeWidth(pageEdge, width);
      syncFull();
    };
    syncFull();
    window.addEventListener("resize", syncFull);
    for (const side of ["left", "right"]) {
      installGrip(document.querySelector(".pair-grip." + side), {
        kind: "page",
        edge: pageEdge,
        widthAt: (x) => pageWidthAt(x, window.innerWidth),
        setWidth: setPageWidth,
      });
    }
    installGrip(document.querySelector(".pair-grip.side"), {
      kind: "side",
      edge: sidebarEdge,
      widthAt: (x) => {
        const left = appBody ? appBody.getBoundingClientRect().left : 0;
        return sidebarWidthAt(x, left);
      },
      setWidth: (width) => applyEdgeWidth(sidebarEdge, width),
    });
    return () => {
      const restore = keepPlace();
      root.dataset.edgeDrag = "page";
      setPageWidth(pageEdge.rest);
      applyEdgeWidth(sidebarEdge, sidebarEdge.rest);
      root.getBoundingClientRect();
      restore();
      delete root.dataset.edgeDrag;
      saveEdgeWidth(pageEdge, pageEdge.rest);
      saveEdgeWidth(sidebarEdge, sidebarEdge.rest);
    };
  }

  const resetLayoutWidths = installEdges();
`.trim();
