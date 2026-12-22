export const PAIR_CARDS_CSS = `
@layer theme, base, components, utilities;
@layer components {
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
  border-radius: 16px;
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
.pair-step-list {
  list-style: none;
  margin: 12px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.pair-step-row {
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
.pair-prop-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin: 16px -20px -18px;
  padding: 8px 8px 8px 20px;
  border-top: 1px solid var(--line);
  background: none;
  border-radius: 0 0 15px 15px;
}
.pair-prop-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}
.pair-check {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  color: var(--fg-2);
  font: 500 13px/1 var(--sans);
  cursor: pointer;
  user-select: none;
}
.pair-check input {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  opacity: 0;
  pointer-events: none;
}
.pair-check-box {
  width: 16px;
  height: 16px;
  flex: none;
  border-radius: 5px;
  box-shadow: inset 0 0 0 1.5px var(--line-2);
  background: var(--raise);
  color: var(--on-accent);
  display: grid;
  place-items: center;
  transition: background 0.12s, box-shadow 0.12s;
}
.pair-check-box svg {
  width: 10px;
  height: 10px;
  display: block;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0;
  transition: opacity 0.12s;
}
.pair-check:hover .pair-check-box {
  box-shadow: inset 0 0 0 1.5px var(--fg-3);
}
.pair-check input:checked + .pair-check-box {
  background: var(--accent);
  box-shadow: none;
}
.pair-check input:checked + .pair-check-box svg {
  opacity: 1;
}
.pair-check input:checked ~ .pair-check-label {
  color: var(--fg);
}
.pair-check input:focus-visible + .pair-check-box {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.pair-card .pk-btn[data-variant="outline"] {
  border: 1px solid var(--line-2);
  background: var(--raise);
  color: var(--fg);
}
@media (hover: hover) {
  .pair-card .pk-btn[data-variant="outline"]:hover {
    background: var(--wash);
    color: var(--fg);
  }
}
.pair-card .pk-btn.primary {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--on-accent);
}
@media (hover: hover) {
  .pair-card .pk-btn.primary:hover {
    background: color-mix(in srgb, var(--accent) 88%, var(--fg));
    border-color: color-mix(in srgb, var(--accent) 88%, var(--fg));
    color: var(--on-accent);
  }
}
.pair-card .pk-btn[data-variant="ghost"],
.pair-card .pk-btn.pair-btn-ghost {
  border-color: transparent;
  background: none;
  color: var(--fg-2);
}
@media (hover: hover) {
  .pair-card .pk-btn[data-variant="ghost"]:hover,
  .pair-card .pk-btn.pair-btn-ghost:hover {
    border-color: transparent;
    background: var(--wash);
    color: var(--fg);
  }
}
.pair-prop-split {
  --pair-split-divider: color-mix(in srgb, var(--on-accent) 28%, transparent);
  position: relative;
  display: inline-flex;
  flex: none;
  border-radius: 8px;
}
.pair-prop-split:has(> .pk-btn:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.pair-card .pair-prop-split .pk-btn:focus-visible {
  outline: none;
}
:root[data-theme="dark"] .pair-prop-split {
  --pair-split-divider: color-mix(in srgb, var(--on-accent) 36%, transparent);
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .pair-prop-split {
    --pair-split-divider: color-mix(in srgb, var(--on-accent) 36%, transparent);
  }
}
.pair-prop-split .pk-btn {
  font-weight: 600;
}
.pair-card .pk-btn.pair-prop-split-main {
  border-radius: 8px 0 0 8px;
  padding: 0 12px 0 14px;
  justify-content: center;
  text-align: center;
  white-space: nowrap;
}
.pair-card .pk-btn.pair-prop-split-main[data-proposal-action="here"] {
  min-width: max(108px, 12.5ch);
}
.pair-card .pk-btn.pair-prop-split-main[data-proposal-action="sub"] {
  min-width: max(172px, 20.5ch);
}
.pair-card .pk-btn.pair-prop-split-main[data-proposal-action="agent"] {
  min-width: max(176px, 21ch);
}
.pair-card .pk-btn.pair-prop-split-caret {
  width: 30px;
  padding: 0;
  justify-content: center;
  border-radius: 0 8px 8px 0;
  border-left: 1px solid var(--pair-split-divider);
}
.pair-card .pk-btn.pair-prop-split-caret:hover {
  border-left-color: var(--pair-split-divider);
}
.pair-prop-split-caret svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.2;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: rotate 0.14s var(--ease);
}
.pair-prop-split-caret[aria-expanded="true"] svg {
  rotate: 180deg;
}
.pair-card .pk-btn.pair-prop-split-caret[aria-expanded="true"] {
  background: color-mix(in srgb, var(--accent) 88%, var(--fg));
  border-color: color-mix(in srgb, var(--accent) 88%, var(--fg));
  border-left-color: var(--pair-split-divider);
}
.pair-pop.pair-prop-menu {
  top: calc(100% + 6px);
  bottom: auto;
  right: 0;
  left: auto;
  width: 300px;
  max-width: calc(100vw - 24px);
  padding: 4px;
  transform-origin: top right;
  animation: pair-prop-menu-in 0.14s var(--ease);
}
.pair-pop.pair-prop-menu[data-flip="up"] {
  top: auto;
  bottom: calc(100% + 6px);
  transform-origin: bottom right;
}
.pair-pop.pair-prop-menu[data-align="start"] {
  left: 0;
  right: auto;
  transform-origin: top left;
}
.pair-pop.pair-prop-menu[data-flip="up"][data-align="start"] {
  transform-origin: bottom left;
}
@keyframes pair-prop-menu-in {
  from { opacity: 0; transform: scale(0.97) translateY(-2px); }
}
.pair-prop-menu .pair-pop-row {
  display: grid;
  grid-template-columns: 16px 1fr;
  gap: 8px;
  align-items: start;
  padding: 8px 10px 8px 8px;
  border-radius: 8px;
  text-align: left;
}
.pair-prop-menu .pair-pop-row:hover,
.pair-prop-menu .pair-pop-row:focus-visible {
  background: var(--wash);
  outline: none;
}
.pair-prop-menu-check {
  margin-top: 2px;
  width: 16px;
  height: 16px;
  display: grid;
  place-items: center;
  color: var(--accent);
  visibility: hidden;
}
.pair-prop-menu-check svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.4;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pair-prop-menu [aria-checked="true"] .pair-prop-menu-check {
  visibility: visible;
}
.pair-prop-menu .pair-pop-row .pair-t {
  display: block;
  font: 550 13px/18px var(--sans);
  color: var(--fg);
  white-space: normal;
  overflow: visible;
  text-overflow: clip;
}
.pair-prop-menu .pair-pop-row .pair-s {
  display: block;
  font: 400 12.5px/17px var(--sans);
  color: var(--fg-2);
  white-space: normal;
}
.pair-proposal-card.is-declined {
  opacity: 1;
  background: none;
  border-style: dashed;
  border-color: var(--line-2);
  padding: 12px 12px 12px 20px;
}
.pair-proposal-card.is-declined .pair-card-head {
  align-items: center;
  gap: 8px;
}
.pair-proposal-card.is-declined .pair-card-title {
  color: var(--fg-2);
  font-weight: 550;
}
.pair-proposal-card.is-declined .pair-card-sub {
  color: var(--fg-3);
  margin-top: 2px;
}
.pair-declined-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  flex: none;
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
  flex: none;
}
.pair-round-progress {
  box-sizing: border-box;
  padding: 0;
}
.pair-round-progress-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 10px 14px;
  box-sizing: border-box;
  cursor: pointer;
  list-style: none;
  min-width: 0;
}
.pair-round-progress-head.is-idle {
  cursor: default;
}
.pair-round-progress-head.is-idle::after {
  content: none;
}
.pair-round-progress-title.is-idle {
  font-weight: 500;
  color: var(--fg-2);
}
.pair-prog-ic.idle {
  width: 8px;
  height: 8px;
  margin: 0 4px;
  background: var(--fg-3);
  opacity: 0.45;
}
.pair-round-progress-head::-webkit-details-marker {
  display: none;
}
.pair-round-progress-title {
  flex: 1;
  min-width: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pair-round-progress-count {
  font-size: 12px;
  color: var(--fg-3);
  flex: none;
}
.pair-disclosure-chevron {
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--fg-3);
  flex: none;
  transition:
    transform 0.2s cubic-bezier(0.22, 1, 0.36, 1),
    color 0.14s ease;
}
.pair-disclosure-chevron svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pair-round-progress-head:hover .pair-disclosure-chevron,
.pair-round-summary-head:hover .pair-disclosure-chevron {
  color: var(--fg-2);
}
.pair-round-progress[open]:not([data-animating="closing"]) > .pair-round-progress-head > .pair-disclosure-chevron,
.pair-round-summary[open]:not([data-animating="closing"]) > .pair-round-summary-head > .pair-disclosure-chevron {
  transform: rotate(180deg);
}
.pair-round-progress[open] > .pair-prog-list:first-of-type {
  margin-top: 0;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}
.pair-round-progress > .pair-prog-list {
  padding: 0 14px 10px;
}
.pair-round-progress > .pair-prog-divider {
  padding: 0 14px;
}
.pair-prog-divider {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 10px 0 4px;
  font: 600 10.5px/1 var(--sans);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--fg-3);
}
.pair-prog-divider::after {
  content: "";
  flex: 1;
  height: 1px;
  background: var(--line);
}
.pair-prog-list.pair-prog-threads {
  margin-top: 2px;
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
  box-sizing: border-box;
  background: var(--raise);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 0;
}
.pair-round-summary-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 10px 14px;
  box-sizing: border-box;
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
.pair-round-summary-list {
  list-style: none;
  margin: 0;
  padding: 8px 14px 10px;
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
@media (max-width: 560px) {
  .pair-card {
    padding: 16px;
  }
  .pair-card.pair-round-progress {
    padding: 0;
  }
  .pair-round-progress-head,
  .pair-round-summary-head {
    padding: 10px 16px;
  }
  .pair-round-progress > .pair-prog-list,
  .pair-round-summary-list {
    padding-left: 16px;
    padding-right: 16px;
  }
  .pair-round-progress > .pair-prog-divider {
    padding: 0 16px;
  }
  .pair-agreed-list {
    padding: 6px 16px;
  }
  .pair-prop-foot {
    margin: 14px -16px -16px;
    padding: 8px 8px 8px 16px;
    gap: 8px;
  }
  .pair-prop-foot .pair-check {
    gap: 6px;
    white-space: nowrap;
  }
  .pair-prop-foot .pair-prop-actions {
    gap: 6px;
  }
  .pair-prop-foot .pair-prop-actions > .pk-btn {
    padding: 0 10px;
  }
  .pair-card .pk-btn.pair-prop-split-main {
    padding: 0 10px 0 12px;
  }
  .pair-card .pk-btn.pair-prop-split-main[data-proposal-action="here"] {
    min-width: max(88px, 10ch);
  }
  .pair-card .pk-btn.pair-prop-split-main[data-proposal-action="sub"],
  .pair-card .pk-btn.pair-prop-split-main[data-proposal-action="agent"] {
    min-width: 0;
  }
}
@media (pointer: coarse), (max-width: 560px) {
  .pair-prop-foot .pk-btn,
  .pair-proposal-card.is-declined .pk-btn,
  .pair-check {
    min-height: 40px;
  }
  .pair-card .pk-btn.pair-prop-split-caret {
    width: 34px;
  }
  .pair-prop-menu .pair-pop-row {
    padding: 10px 12px 10px 8px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .pk-pulse,
  .pair-pop.pair-prop-menu {
    animation: none;
  }
  .pair-prop-split-caret svg,
  .pair-disclosure-chevron,
  .pair-check-box,
  .pair-check-box svg {
    transition: none;
  }
}
}
`.trim();
