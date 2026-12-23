export const PAIR_WORK_CSS = `
/* Sidebar Proposed count badge on Work */
.pair-nav-count {
  flex: none;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--wash-2);
  color: var(--fg-2);
  font: 600 11px/18px var(--sans);
  font-variant-numeric: tabular-nums;
  text-align: center;
  box-sizing: border-box;
}
.pair-nav-item[aria-current="page"] .pair-nav-count {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  color: var(--accent);
}

/* Work page header & New work item toggle */
.pair-work-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.pair-work-head h1 {
  margin: 0;
}
.pair-work-new-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid var(--line-2);
  background: var(--raise);
  color: var(--fg);
  font: 500 12.5px/1 var(--sans);
  white-space: nowrap;
  cursor: pointer;
  transition:
    background 0.14s,
    border-color 0.14s,
    color 0.14s;
}
.pair-work-new-btn svg {
  flex: none;
  color: var(--fg-2);
}
.pair-work-new-btn:hover {
  background: var(--wash);
  border-color: var(--line-2);
}
.pair-work-new-btn[aria-expanded="true"] {
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 34%, transparent);
  color: var(--accent);
}
.pair-work-new-btn[aria-expanded="true"] svg {
  color: var(--accent);
}
.pair-work-new-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.pair-work-progress {
  margin-bottom: 18px;
}

/* Work 3-tab bar (Running / Proposed / Done) */
.pair-work-tabs {
  position: relative;
  display: flex;
  align-items: stretch;
  gap: 4px;
  margin: 0 0 16px;
  box-shadow: inset 0 -1px 0 var(--line);
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}
.pair-work-tabs::-webkit-scrollbar {
  display: none;
}
.pair-work-tab-ink {
  position: absolute;
  left: 0;
  bottom: 0;
  height: 2px;
  width: 0;
  border-radius: 2px 2px 0 0;
  background: var(--accent);
  pointer-events: none;
  opacity: 0;
  transform: translateX(0);
  transition:
    transform 200ms cubic-bezier(0.22, 1, 0.36, 1),
    width 200ms cubic-bezier(0.22, 1, 0.36, 1);
}
.pair-work-tabs[data-ink-ready="1"] .pair-work-tab-ink {
  opacity: 1;
}
.pair-work-tabs[data-ink-snap="1"] .pair-work-tab-ink {
  transition: none;
}
.pair-work-tabs[data-ink-ready="1"] .pair-work-tab[aria-selected="true"] {
  border-bottom-color: transparent;
}
@media (prefers-reduced-motion: reduce) {
  .pair-work-tab-ink {
    transition: none;
  }
}
.pair-work-tab {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  flex: none;
  padding: 9px 12px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--fg-2);
  font: 500 13.5px/1.2 var(--sans);
  white-space: nowrap;
  cursor: pointer;
}
@media (hover: hover) {
  .pair-work-tab:hover {
    color: var(--fg);
  }
}
.pair-work-tab[aria-selected="true"] {
  border-bottom-color: var(--accent);
  color: var(--fg);
  font-weight: 600;
}
.pair-work-tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
  border-radius: 6px 6px 0 0;
}
.pair-work-count {
  color: var(--fg-3);
  font: 500 12px/1 var(--sans);
  font-variant-numeric: tabular-nums;
}
.pair-work-tab[aria-selected="true"] .pair-work-count {
  color: var(--fg-2);
}
.pair-work-empty {
  margin: 12px 0 0;
  font-size: 13.5px;
  color: var(--fg-3);
}
.pair-work-cards > [hidden] {
  display: none !important;
}

/* Card additions for reviewer-authored items, images, and done states */
.pair-done-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  font: 500 11.5px/1.2 var(--sans);
  background: var(--wash-2);
  color: var(--fg-2);
}
.pair-prop-origin {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--fg-3);
}
.pair-prop-images {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.pair-prop-img-link {
  display: block;
  margin: 0;
  width: 72px;
  height: 72px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--line);
  background: var(--page);
  flex: none;
  cursor: zoom-in;
}
.pair-prop-img-link img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

[data-proposal].pair-prop-flash {
  box-shadow:
    0 0 0 2px var(--accent),
    0 8px 24px color-mix(in srgb, var(--accent) 18%, transparent);
  transition: box-shadow 260ms ease;
}
@media (pointer: coarse) {
  .pair-work-new-btn,
  .pair-work-tab {
    height: auto;
    min-height: 44px;
  }
}
`.trim();
