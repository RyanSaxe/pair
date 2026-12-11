export const PAIR_CARDS_CSS = `
.pk-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.pk-stack > .pk-card + .pk-card {
  margin-top: 0;
}
.pair-card {
  background: var(--raise);
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 18px 20px;
  min-width: 0;
}
.pair-card button:focus-visible,
.pair-card a:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.pair-card-eyebrow {
  font: 600 11px/1 var(--sans);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--fg-3);
  margin-bottom: 6px;
}
.pair-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.pair-card-title {
  margin: 0;
  font-size: 15.5px;
  line-height: 1.35;
  font-weight: 620;
  color: var(--fg);
}
.pair-card-sub,
.pair-task-summary {
  margin: 6px 0 0;
  font-size: 13.5px;
  color: var(--fg-2);
}
.pair-empty-state {
  margin: 4px 0 0;
  font-size: 14px;
  color: var(--fg-2);
}
.pair-agreed-list {
  padding: 6px 20px;
}
.pair-agreed-rows {
  list-style: none;
  margin: 0;
  padding: 0;
}
.pair-agreed-item {
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
}
.pair-agreed-item:last-child {
  border-bottom: 0;
}
.pair-agreed-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.pair-agreed-title {
  font-weight: 580;
  font-size: 14px;
  color: var(--fg);
}
.pair-agreed-detail {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--fg-2);
}
.pair-agreed-source {
  margin-top: 6px;
  font-size: 12px;
  color: var(--fg-3);
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.pair-source-quote {
  font-style: italic;
}
.pk-sig {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font: 600 11px/1.2 var(--sans);
  background: var(--accent-soft);
  color: var(--accent);
}
.pk-pulse {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  flex: none;
  box-shadow: 0 0 0 3px var(--accent-soft);
  animation: pair-pulse 1.8s ease-in-out infinite;
}
@keyframes pair-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.88); }
}
.pair-running-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  font: 550 11.5px/1.2 var(--sans);
  background: var(--accent-soft);
  color: var(--accent);
}
.pair-declined-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  font: 550 11.5px/1.2 var(--sans);
  background: var(--wash-2);
  color: var(--fg-3);
}
.pair-step-list,
.pair-progress-rows {
  list-style: none;
  margin: 12px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.pair-step-row,
.pair-progress-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13.5px;
  color: var(--fg);
}
.pair-step-row[data-status="queued"] .pair-step-label {
  color: var(--fg-2);
}
.pair-step-ic {
  width: 14px;
  height: 14px;
  display: inline-grid;
  place-items: center;
  flex: none;
}
.pair-step-ic.done {
  color: var(--ok);
}
.pair-step-ic.done svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pair-step-ic.queued {
  width: 8px;
  height: 8px;
  margin: 0 3px;
  border-radius: 50%;
  border: 1.5px solid var(--fg-3);
}
.pair-switch {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  background: transparent;
  border: 0;
  padding: 2px 0;
  color: var(--fg-2);
  font: 500 13px/1.2 var(--sans);
  cursor: pointer;
}
.pair-switch-track {
  width: 32px;
  height: 18px;
  border-radius: 999px;
  background: var(--wash-2);
  border: 1px solid var(--line-2);
  position: relative;
  transition: background 0.16s var(--ease), border-color 0.16s var(--ease);
}
.pair-switch-thumb {
  position: absolute;
  top: 1px;
  left: 1px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--raise);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
  transition: transform 0.16s var(--ease);
}
.pair-switch[aria-checked="true"] .pair-switch-track {
  background: var(--accent);
  border-color: var(--accent);
}
.pair-switch[aria-checked="true"] .pair-switch-thumb {
  transform: translateX(14px);
}
.pair-prop-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin: 16px -20px -18px;
  padding: 12px 20px;
  border-top: 1px solid var(--line);
  background: var(--wash);
  border-radius: 0 0 11px 11px;
}
.pair-prop-foot .pair-switch {
  padding: 0;
}
.pair-prop-grow {
  flex: 1;
}
.pair-prop-split {
  position: relative;
  display: inline-flex;
}
.pair-prop-split .pk-btn {
  font-weight: 600;
}
.pair-prop-split .pair-prop-split-main {
  border-radius: 8px 0 0 8px;
}
.pair-prop-split .pair-prop-split-caret {
  border-radius: 0 8px 8px 0;
  padding: 0 8px;
  border-left: 1px solid color-mix(in srgb, var(--on-accent) 30%, transparent);
}
.pair-prop-split .pair-prop-split-caret:hover {
  border-left-color: color-mix(in srgb, var(--on-accent) 30%, transparent);
}
.pair-prop-split-caret svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pair-prop-menu {
  right: 0;
  bottom: calc(100% + 6px);
  width: 280px;
  max-width: calc(100vw - 48px);
}
.pair-prop-menu[data-flip="down"] {
  top: calc(100% + 6px);
  bottom: auto;
}
.pair-prop-menu[data-align="start"] {
  left: 0;
  right: auto;
}
.pair-prop-menu .pair-pop-row {
  text-align: left;
  align-items: flex-start;
}
.pair-prop-menu .pair-t,
.pair-prop-menu .pair-s {
  display: block;
  white-space: normal;
}
.pair-prop-menu .pair-pop-row:hover {
  background: var(--wash);
}
.pair-prop-acts {
  margin-top: 14px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.pk-btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
}
.pk-btn.primary:hover {
  background: color-mix(in srgb, var(--accent) 88%, var(--fg));
  border-color: color-mix(in srgb, var(--accent) 88%, var(--fg));
  color: var(--on-accent);
}
.pk-btn.pair-btn-quiet {
  color: var(--fg-2);
}
.pk-btn.pair-btn-quiet:hover {
  color: var(--fg);
}
.pair-proposal-card.is-declined {
  opacity: 0.72;
}
.pair-progress-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.pair-progress-name {
  font-weight: 560;
  font-size: 13.5px;
}
.pair-progress-detail {
  font-size: 12.5px;
  color: var(--fg-2);
}
.pair-step-ic.clock {
  color: var(--fg-3);
}
.pair-step-ic.clock svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pair-round-elapsed {
  font: 450 12px/1 var(--mono);
  color: var(--fg-3);
  font-variant-numeric: tabular-nums;
}
.pair-prog-ic {
  width: 16px;
  height: 16px;
  flex: none;
  display: inline-grid;
  place-items: center;
  border-radius: 50%;
}
.pair-prog-ic.done {
  background: var(--ok);
  color: var(--raise);
}
.pair-prog-ic.done svg {
  width: 10px;
  height: 10px;
  fill: none;
  stroke: currentColor;
  stroke-width: 3;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pair-prog-ic.queued {
  box-shadow: inset 0 0 0 1.5px var(--fg-3);
  opacity: 0.6;
}
.pair-prog-list {
  list-style: none;
  margin: 12px 0 0;
  padding: 0;
}
.pair-prog-row {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  gap: 2px 12px;
  align-items: center;
  padding: 9px 0;
  border-top: 1px solid var(--line);
  font-size: 13.5px;
  color: var(--fg);
}
.pair-prog-row:first-child {
  border-top: 0;
  padding-top: 2px;
}
.pair-prog-row:last-child {
  padding-bottom: 0;
}
.pair-prog-row .pk-pulse {
  justify-self: center;
}
.pair-prog-title {
  font-weight: 560;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pair-prog-link {
  color: inherit;
  text-decoration: none;
}
.pair-prog-link:hover {
  color: var(--accent);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.pair-prog-row[data-state="queued"] .pair-prog-title {
  color: var(--fg-2);
  font-weight: 500;
}
.pair-prog-meta {
  font: 450 12px/1 var(--mono);
  color: var(--fg-3);
  flex: none;
  font-variant-numeric: tabular-nums;
}
.pair-prog-note {
  grid-column: 2 / 4;
  margin: 0;
  font-size: 13px;
  color: var(--fg-2);
  overflow-wrap: anywhere;
}
.pair-round-summary {
  background: var(--raise);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 10px 14px;
}
.pair-round-summary-head {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  list-style: none;
  font-size: 13px;
  font-weight: 520;
  color: var(--fg-2);
}
.pair-round-summary-head::-webkit-details-marker {
  display: none;
}
.pair-round-summary-label {
  flex: 1;
  min-width: 0;
}
.pair-round-summary-head::after {
  content: "▾";
  color: var(--fg-3);
  font-size: 11.5px;
}
.pair-round-summary[open] > .pair-round-summary-head::after {
  content: "▴";
}
.pair-round-summary-list {
  list-style: none;
  margin: 8px 0 0;
  padding: 8px 0 0;
  border-top: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.pair-round-summary-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 0;
  font-size: 13.5px;
  color: var(--fg);
}
.pair-round-summary-row .pair-prog-title {
  flex: 1;
  font-weight: 450;
}
.pair-progress-time {
  font: 400 12px/1 var(--mono);
  color: var(--fg-3);
  flex: none;
}
@media (max-width: 560px) {
  .pair-prop-foot {
    gap: 10px;
  }
  .pair-prop-foot .pair-switch {
    flex: 1 1 100%;
  }
  .pair-prop-foot .pair-prop-grow {
    display: none;
  }
  .pair-prop-foot .pair-prop-split {
    flex: 1;
  }
  .pair-prop-foot .pair-prop-split-main {
    flex: 1;
    justify-content: center;
  }
  .pair-prop-menu {
    right: 0;
    left: auto;
    width: min(280px, calc(100vw - 64px));
  }
}
@media (prefers-reduced-motion: reduce) {
  .pk-pulse {
    animation: none;
  }
}
`.trim();
