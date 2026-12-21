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
  font: 550 12.5px/1 var(--sans);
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
.pair-work-tab {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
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
.pair-work-tab:hover {
  color: var(--fg);
}
.pair-work-tab[aria-selected="true"] {
  border-bottom-color: var(--accent);
  color: var(--fg);
  font-weight: 620;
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
  font: 550 11.5px/1.2 var(--sans);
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
  width: 72px;
  height: 72px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--line);
  background: var(--page);
  flex: none;
}
.pair-prop-img-link img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

/* New work item native <dialog> modal popup */
.pair-new-work-dialog {
  width: min(560px, calc(100vw - 24px));
  max-width: calc(100vw - 24px);
  max-height: min(86dvh, calc(100dvh - 32px));
  margin: auto;
  padding: 0;
  border: 1px solid var(--line-2);
  border-radius: 16px;
  background: var(--raise);
  color: var(--fg);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.34);
  overflow: hidden;
  box-sizing: border-box;
}
.pair-new-work-dialog:not([open]) {
  display: none !important;
}
.pair-new-work-dialog[open] {
  display: flex;
  flex-direction: column;
}
.pair-new-work-dialog::backdrop {
  background: rgba(15, 17, 26, 0.48);
  -webkit-backdrop-filter: blur(3px);
  backdrop-filter: blur(3px);
}
.pair-new-work-form {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  max-height: min(86dvh, calc(100dvh - 32px));
}
.pair-new-work-hd {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 12px 12px 18px;
  border-bottom: 1px solid var(--line);
}
.pair-new-work-title {
  margin: 0 !important;
  font: 600 15px/1.25 var(--sans);
  color: var(--fg);
}
.pair-new-work-close {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--fg-2);
  width: 30px;
  height: 30px;
  border-radius: 8px;
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  flex: none;
}
.pair-new-work-close:hover {
  background: var(--wash);
  color: var(--fg);
}
.pair-new-work-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.pair-new-work-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.pair-new-work-label-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.pair-new-work-label {
  font: 580 12.5px/1.2 var(--sans);
  color: var(--fg-2);
}
.pair-new-work-counter {
  font: 450 11.5px/1 var(--mono);
  color: var(--fg-3);
  font-variant-numeric: tabular-nums;
}
.pair-new-work-input,
.pair-new-work-textarea {
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;
  padding: 9px 12px;
  border: 1px solid var(--line-2);
  border-radius: 8px;
  background: var(--card);
  color: var(--fg);
  font-family: var(--sans);
  font-size: 16px;
  line-height: 1.45;
}
@media (min-width: 769px) and (hover: hover) and (pointer: fine) {
  .pair-new-work-input,
  .pair-new-work-textarea {
    font-size: 14px;
  }
}
.pair-new-work-desc-box {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line-2);
  border-radius: 8px;
  background: var(--card);
  overflow: hidden;
}
.pair-new-work-desc-box:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.pair-new-work-desc-box .pair-new-work-textarea {
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  resize: vertical;
  min-height: 88px;
}
.pair-new-work-desc-box .pair-new-work-textarea:focus {
  border: 0;
  box-shadow: none;
}
.pair-new-work-desc-bar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 4px 8px 6px;
}
.pair-new-work-icon-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--fg-2);
  width: 30px;
  height: 30px;
  border-radius: 7px;
  display: inline-grid;
  place-items: center;
  cursor: pointer;
}
.pair-new-work-icon-btn:hover {
  background: var(--wash);
  color: var(--fg);
}
.pair-new-work-upload-status {
  margin-right: auto;
  font-size: 12.5px;
  color: var(--fg-2);
}
.pair-new-work-thumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.pair-new-work-thumbs[hidden] {
  display: none !important;
}
.pair-new-work-thumb {
  position: relative;
  width: 72px;
  height: 72px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--line-2);
  background: var(--card);
  flex: none;
}
.pair-new-work-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.pair-new-work-thumb-remove {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  border: 0;
  background: rgba(15, 17, 26, 0.72);
  color: #fff;
  font: 600 14px/1 var(--sans);
  display: grid;
  place-items: center;
  cursor: pointer;
}
.pair-new-work-thumb-remove:hover {
  background: rgba(15, 17, 26, 0.9);
}
.pair-new-work-places {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.pair-new-work-places legend {
  padding: 0;
  margin-bottom: 8px;
}
.pair-new-work-place-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: 8px;
}
.pair-new-work-place-opt {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 11px;
  border: 1px solid var(--line-2);
  border-radius: 9px;
  background: var(--card);
  cursor: pointer;
  min-width: 0;
}
.pair-new-work-place-opt:has(input:checked) {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.pair-new-work-place-opt:has(input:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.pair-new-work-place-opt input {
  margin: 3px 0 0;
  accent-color: var(--accent);
  flex: none;
}
.pair-new-work-place-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.pair-new-work-place-title {
  font: 600 13px/1.25 var(--sans);
  color: var(--fg);
}
.pair-new-work-place-desc {
  font: 400 12px/1.35 var(--sans);
  color: var(--fg-2);
}
.pair-new-work-error {
  margin: 0;
  font-size: 13px;
  color: var(--pk-danger, var(--red));
}
.pair-new-work-actions {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 12px 18px;
  border-top: 1px solid var(--line);
  background: var(--raise);
}
.pair-new-work-dialog .pk-btn {
  border: 1px solid var(--line-2);
  background: var(--raise);
  color: var(--fg);
}
.pair-new-work-dialog .pk-btn:hover {
  background: var(--wash);
  color: var(--fg);
}
.pair-new-work-dialog .pk-btn.primary {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--on-accent);
}
.pair-new-work-dialog .pk-btn.primary:hover {
  background: color-mix(in srgb, var(--accent) 88%, var(--fg));
  border-color: color-mix(in srgb, var(--accent) 88%, var(--fg));
  color: var(--on-accent);
}
[data-proposal].pair-prop-flash {
  box-shadow:
    0 0 0 2px var(--accent),
    0 8px 24px color-mix(in srgb, var(--accent) 18%, transparent);
  transition: box-shadow 260ms ease;
}
.pair-new-work-submit-group {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
@media (pointer: coarse) {
  .pair-new-work-close,
  .pair-new-work-icon-btn {
    width: 40px;
    height: 40px;
  }
  .pair-new-work-actions .pk-btn,
  .pair-work-new-btn,
  .pair-work-tab {
    height: auto;
    min-height: 44px;
  }
  .pair-new-work-thumb-remove {
    top: 0;
    right: 0;
    width: 40px;
    height: 40px;
    border-radius: 0 8px 0 12px;
    background: radial-gradient(
      circle at center,
      rgba(15, 17, 26, 0.78) 12px,
      transparent 13px
    );
    font-size: 16px;
  }
  .pair-new-work-thumb-remove:hover,
  .pair-new-work-thumb-remove:active {
    background: radial-gradient(
      circle at center,
      rgba(15, 17, 26, 0.92) 12px,
      transparent 13px
    );
  }
}
@media (max-width: 560px) {
  .pair-new-work-actions {
    flex-direction: column;
    align-items: stretch;
  }
  .pair-new-work-submit-group {
    margin-left: 0;
    width: 100%;
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
  .pair-new-work-actions .pk-btn {
    width: 100%;
    justify-content: center;
  }
}
`.trim();
