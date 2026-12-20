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

/* Mobile sidebar close button (shown only when rail is a mobile drawer) */
.pair-rail-close {
  display: none;
}

/* Quiet on-page indicator when viewing a past (read-only) round */
.pair-past-round-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin: 0 0 16px;
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--accent-soft);
  border: 1px solid color-mix(in srgb, var(--accent) 22%, transparent);
  font: 500 13px/1.35 var(--sans);
  color: var(--fg);
}
.pair-past-round-text {
  color: var(--fg-2);
}
.pair-past-round-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 30px;
  padding: 4px 11px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  background: var(--card);
  color: var(--accent);
  font: 600 12.5px/1 var(--sans);
  cursor: pointer;
}
.pair-past-round-btn:hover {
  background: color-mix(in srgb, var(--accent) 12%, var(--card));
}
.pair-past-round-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* Phones and narrow windows (<= 820px, zero overflow at 375px) */
@media (max-width: 820px) {
  .pair-rail-close {
    display: inline-grid;
    place-items: center;
    flex: none;
    width: 44px;
    height: 44px;
    border-radius: 8px;
    color: var(--fg-2);
    padding: 0;
  }
  .pair-rail-close:hover,
  .pair-rail-close:active {
    background: var(--wash);
    color: var(--fg);
  }
  .pair-rail-close:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .pair-rail-close svg {
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.85;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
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
    width: 276px;
    max-width: 84vw;
    z-index: 50;
    margin-left: 0;
    border-right: 0;
    border-radius: 0 16px 16px 0;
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
  :root:not([data-sidebar="open"]) .pair-rail {
    margin-left: 0;
    transform: translateX(-100%);
    visibility: hidden;
    pointer-events: none;
    box-shadow: none;
    transition:
      transform 280ms cubic-bezier(0.22, 1, 0.36, 1),
      box-shadow 200ms ease,
      visibility 0s 280ms;
  }
  :root[data-sidebar="open"] .pair-rail {
    margin-left: 0;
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
    padding: 14px 20px calc(112px + env(safe-area-inset-bottom, 0px));
  }
  .pair-doc:not(:has(> .pg-strip)) {
    padding-top: 32px;
  }
}

/* Tablet (641px..960px): keep right content clear of the floating vertical dock */
@media (min-width: 641px) and (max-width: 960px) {
  .pair-doc {
    padding-right: 68px;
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
  .pair-doc {
    padding: 14px 18px calc(112px + env(safe-area-inset-bottom, 0px));
  }
  .pair-doc:not(:has(> .pg-strip)) {
    padding-top: 24px;
  }
  .pair-past-round-btn {
    min-height: 36px;
    padding: 6px 13px;
    font-size: 13px;
  }
  :where(.pair-main table:not(.pk-table):not(.pk-dt-table)) {
    display: block;
    overflow-x: auto;
    max-width: 100%;
    -webkit-overflow-scrolling: touch;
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
  .pair-scrim,
  .pair-pop,
  .pair-grip::after,
  .pair-nav-ver .pair-ic svg {
    transition: none !important;
    animation: none !important;
  }
}
`.trim();
