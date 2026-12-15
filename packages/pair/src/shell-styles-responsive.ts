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

/* Phones and narrow windows (<= 820px, zero overflow at 375px) */
@media (max-width: 820px) {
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
    width: 268px;
    max-width: 86vw;
    z-index: 50;
    margin-left: 0;
    box-shadow: var(--shadow-pop);
    transition: translate 0.24s var(--ease);
  }
  :root:not([data-sidebar="open"]) .pair-rail {
    margin-left: 0;
    translate: -105% 0;
    visibility: hidden;
    transition:
      translate 0.24s var(--ease),
      visibility 0s 0.24s;
  }
  :root[data-sidebar="open"] .pair-rail {
    margin-left: 0;
    translate: 0 0;
    visibility: visible;
  }
  :root[data-sidebar="open"] .pair-scrim {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 45;
    background: color-mix(in srgb, var(--fg) 28%, transparent);
  }
  :root[data-theme="dark"][data-sidebar="open"] .pair-scrim {
    background: rgba(10, 10, 16, 0.55);
  }
  .pair-nav {
    padding-bottom: max(16px, env(safe-area-inset-bottom));
  }
  .pair-doc {
    padding: 14px 20px calc(112px + env(safe-area-inset-bottom, 0px));
  }
  .pair-doc:not(:has(> .pg-strip)) {
    padding-top: 32px;
  }
}

@media (max-width: 720px) {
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
  .pair-nav-vers li .pair-nav-cmp {
    display: inline-flex;
    min-height: 44px;
    height: auto;
    margin: 0 0 2px 18px;
    padding: 0 12px;
    font-size: 13.5px;
  }
  .pair-doc {
    padding: 14px 18px calc(112px + env(safe-area-inset-bottom, 0px));
  }
  .pair-doc:not(:has(> .pg-strip)) {
    padding-top: 24px;
  }
}

@media (max-height: 500px) {
  .pair-doc {
    padding-bottom: calc(88px + env(safe-area-inset-bottom, 0px));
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
  .pair-pop,
  .pair-grip::after,
  .pair-nav-ver .pair-ic svg {
    transition: none !important;
    animation: none !important;
  }
}
`.trim();
