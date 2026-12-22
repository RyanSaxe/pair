export const PAIR_SHELL_RESPONSIVE_CSS = `
/* Calm live in-progress page status card */
.pair-loading-card {
  background: var(--raise);
  border-radius: 12px;
  box-shadow: 0 0 0 1px var(--line);
  padding: 22px 24px;
  display: grid;
  gap: 12px;
}
.pair-loading-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.pair-loading-head h2 {
  margin: 0;
  flex: 1;
  min-width: 0;
  font-size: 16px;
  font-weight: 620;
}
.pair-loading-elapsed,
.pair-loading-state {
  font: 450 12px/1 var(--mono);
  color: var(--fg-3);
  flex: none;
  font-variant-numeric: tabular-nums;
}
.pair-loading-note {
  margin: 0;
  color: var(--fg-2);
  font-size: 13.5px;
  overflow-wrap: anywhere;
}
.pair-loading-log {
  list-style: none;
  margin: 4px 0 0;
  padding: 12px 0 0;
  border-top: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pair-loading-log-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 12.5px;
}
.pair-loading-log-time {
  font: 400 11.5px/1.3 var(--mono);
  color: var(--fg-3);
  flex: none;
  min-width: 56px;
  font-variant-numeric: tabular-nums;
}
.pair-loading-log-note {
  color: var(--fg-2);
  min-width: 0;
  overflow-wrap: anywhere;
}

/* Desktop fine-pointer inner scroll inside .pair-app (zero outer browser scrollbar) */
@media (min-width: 821px) and (pointer: fine) {
  html,
  body.pair-shell-body {
    height: 100%;
    overflow: hidden;
  }
  .pair-app {
    height: 100dvh;
    min-height: 0;
    overflow: hidden;
  }
  .pair-app-body {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  .pair-rail {
    position: relative;
    top: auto;
    align-self: stretch;
    height: 100%;
  }
  .pair-main {
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
  }
  .pair-scroll {
    flex: 1;
    min-height: 0;
    height: 100%;
    overflow-y: auto;
    overflow-x: clip;
    overscroll-behavior-y: contain;
  }
}

/* Phones, narrow windows (<= 820px), and short coarse-pointer landscapes */
@media (max-width: 820px), (pointer: coarse) and (max-height: 500px) {
  .pair-app {
    border-left: 0;
    border-right: 0;
  }
  .pair-app-body {
    overflow: visible;
  }
  .pair-rail {
    position: fixed;
    inset: 0 auto 0 0;
    align-self: stretch;
    height: auto;
    width: 276px;
    max-width: 84vw;
    z-index: 50;
    margin-left: 0;
    border-right: 1px solid var(--line);
    border-radius: 0;
    background: var(--raise);
    box-shadow: none;
    will-change: transform;
    transform: translateX(-100%);
    visibility: hidden;
    pointer-events: none;
    transition:
      transform 280ms cubic-bezier(0.22, 1, 0.36, 1),
      box-shadow 220ms ease,
      visibility 0s 280ms;
  }
  :root[data-sidebar="open"] .pair-rail {
    transform: translateX(0);
    visibility: visible;
    pointer-events: auto;
    box-shadow:
      0 0 0 1px var(--line),
      6px 0 24px -4px rgba(15, 17, 26, 0.16),
      18px 0 48px -8px rgba(15, 17, 26, 0.24);
    transition:
      transform 280ms cubic-bezier(0.22, 1, 0.36, 1),
      box-shadow 240ms ease,
      visibility 0s 0s;
  }
  :root[data-theme="dark"][data-sidebar="open"] .pair-rail {
    box-shadow:
      0 0 0 1px var(--line-2),
      8px 0 28px -4px rgba(0, 0, 0, 0.48),
      22px 0 56px -6px rgba(0, 0, 0, 0.62);
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"])[data-sidebar="open"] .pair-rail {
      box-shadow:
        0 0 0 1px var(--line-2),
        8px 0 28px -4px rgba(0, 0, 0, 0.48),
        22px 0 56px -6px rgba(0, 0, 0, 0.62);
    }
  }
  .pair-scrim {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 45;
    opacity: 0;
    pointer-events: none;
    background: rgba(15, 17, 26, 0.28);
    -webkit-backdrop-filter: blur(2.5px);
    backdrop-filter: blur(2.5px);
    will-change: opacity;
    transition: opacity 240ms ease;
  }
  :root[data-theme="dark"] .pair-scrim {
    background: rgba(15, 17, 26, 0.42);
  }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) .pair-scrim {
      background: rgba(15, 17, 26, 0.42);
    }
  }
  :root[data-sidebar="open"] .pair-scrim {
    opacity: 1;
    pointer-events: auto;
  }
  .pair-nav {
    padding-bottom: max(16px, env(safe-area-inset-bottom));
  }
  .pair-doc {
    --doc-pad-x: 20px;
  }
  .pair-doc:not(:has(> .pg-strip)) {
    padding-top: 32px;
  }
}

/* Coarse-pointer touch targets across phones, foldables, and tablets */
@media (pointer: coarse) {
  .pair-round-btn,
  .pair-nav-item,
  .pair-pop-row {
    min-height: 44px;
  }
  .pair-nav-ver {
    min-height: 44px;
    min-width: 44px;
    justify-content: center;
    padding: 0 10px;
    font-size: 13.5px;
  }
  .pair-nav-ver-link {
    min-height: 44px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 8px 10px 8px 28px;
    font-size: 13.5px;
    line-height: 19px;
  }
  .pair-nav-vers li::before {
    top: 18px;
  }
  .pair-nav-vers li:not(:last-child)::after {
    top: 28px;
    bottom: -15px;
  }
}

@media (max-width: 720px) {
  .pair-doc {
    --doc-pad-x: 18px;
  }
  .pair-doc:not(:has(> .pg-strip)) {
    padding-top: 24px;
  }
  :where(.pair-main table:not(.pk-table)) {
    display: block;
    overflow-x: auto;
    max-width: 100%;
    -webkit-overflow-scrolling: touch;
  }
}

/* Narrow phones (<= 640px): clear full-bleed Top-Edge Console and bottom Dock so
 * readers on Pair pages never have to minimize either bar to read top/bottom copy. */
@media (max-width: 640px) {
  .pair-doc,
  .pair-doc:not(:has(> .pg-strip)) {
    padding-top: 52px;
    padding-bottom: calc(
      var(--doc-pad-b, 32px) + max(var(--pair-dock-bottom, 0px), 56px) +
        env(safe-area-inset-bottom, 0px)
    );
  }
}

/* Prevent iOS Safari auto-zoom on touch inputs */
@media (max-width: 768px), (pointer: coarse) {
  .pair-main input,
  .pair-main textarea,
  .pair-main select {
    font-size: 16px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .pair-rail,
  .pair-scrim,
  .pair-pop,
  .pair-grip::after,
  .pair-nav-ver .pair-ic svg {
    transition: none !important;
    animation: none !important;
  }
}
`.trim();
