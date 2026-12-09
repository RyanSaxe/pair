import {
  THEME_TOKEN_KEYS,
  formatThemeCss,
  resolveThemePalettes,
} from "@pair/protocol";
import type { ThemeConfig, ThemeTokens } from "@pair/protocol";

const DERIVED_SHARED_TOKENS = `
:root, [data-theme="light"], [data-theme="dark"] {
  --sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;
  --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
  --ease: cubic-bezier(0.2, 0.8, 0.2, 1);
  --line: color-mix(in srgb, var(--fg) 13%, transparent);
  --line-2: color-mix(in srgb, var(--fg) 22%, transparent);
  --wash: color-mix(in srgb, var(--fg) 6%, transparent);
  --wash-2: color-mix(in srgb, var(--fg) 10%, transparent);
  --accent-soft: color-mix(in srgb, var(--accent) 12%, transparent);
}
:root, [data-theme="light"] {
  --shadow-pop: 0 10px 30px rgba(0, 0, 0, 0.12), 0 0 0 1px var(--line);
  --shadow-ink: 0 2px 8px rgba(0, 0, 0, 0.08);
}
[data-theme="dark"] {
  --shadow-pop: 0 14px 36px rgba(0, 0, 0, 0.45), 0 0 0 1px var(--line);
  --shadow-ink: 0 2px 10px rgba(0, 0, 0, 0.35);
}
`.trim();

function formatDarkMediaFallback(tokens: ThemeTokens): string {
  const decls = THEME_TOKEN_KEYS.map(
    (key) => `    --${key}: ${tokens[key]};`,
  ).join("\n");
  return [
    "@media (prefers-color-scheme: dark) {",
    '  :root:not([data-theme="light"]) {',
    decls,
    "    color-scheme: dark;",
    "    --shadow-pop: 0 14px 36px rgba(0, 0, 0, 0.45), 0 0 0 1px var(--line);",
    "    --shadow-ink: 0 2px 10px rgba(0, 0, 0, 0.35);",
    "  }",
    "}",
  ].join("\n");
}

export function buildUiThemeCss(config?: Partial<ThemeConfig>): string {
  const palettes = resolveThemePalettes(config);
  const parts = [formatThemeCss(config), DERIVED_SHARED_TOKENS];
  if (palettes.mode === "system") {
    parts.push(formatDarkMediaFallback(palettes.dark));
  }
  return parts.join("\n");
}

export const UI_BASE_CSS = `
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font: 400 13.5px/1.5 var(--sans);
  color: var(--fg);
  background: var(--card);
  -webkit-font-smoothing: antialiased;
}
button, textarea { font: inherit; color: inherit; }
button { border: 0; background: none; padding: 0; cursor: pointer; text-align: left; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
[hidden] { display: none !important; }

/* Page canvas: full-bleed, no top bar */
.pk-page {
  max-width: 780px;
  margin: 0 auto;
  padding: 36px 24px 96px;
}
.pk-page-head { margin-bottom: 24px; }
.pk-page-head h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 650;
  line-height: 1.25;
  letter-spacing: -0.015em;
}
.pk-page-sub { margin: 6px 0 0; font-size: 14px; color: var(--fg-2); }

/* Fable v2 honest cards */
.pk-card {
  background: var(--raise);
  border-radius: 12px;
  box-shadow: 0 0 0 1px var(--line);
  padding: 20px 22px;
}
.pk-card + .pk-card { margin-top: 12px; }
.pk-stack > * + * { margin-top: 12px; }
.pk-card h3 { margin: 0; font-size: 15.5px; font-weight: 620; line-height: 1.35; }
.pk-sub { margin: 5px 0 0; color: var(--fg-2); }
.pk-eyebrow {
  font: 600 10.5px/1 var(--sans);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--fg-3);
  margin-bottom: 8px;
}
.pk-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 14px;
}
.pk-sig {
  font: 600 11.5px/1.3 var(--sans);
  color: var(--accent);
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

/* Agreed */
.pk-card.pk-task { background: var(--accent-soft); box-shadow: none; }
.pk-item { padding: 16px 0; border-top: 1px solid var(--line); }
.pk-item:first-child { padding-top: 0; border-top: 0; }
.pk-item:last-child { padding-bottom: 0; }
.pk-item b { font-weight: 620; font-size: 14.5px; }
.pk-item p { margin: 4px 0 0; color: var(--fg-2); }
.pk-source { margin-top: 8px; }
.pk-source > summary { list-style: none; cursor: pointer; display: inline-block; }
.pk-source > summary::-webkit-details-marker { display: none; }
.pk-src {
  font-size: 12.5px;
  color: var(--fg-3);
  text-decoration: underline;
  text-decoration-color: var(--line-2);
  text-underline-offset: 3px;
}
.pk-src:hover { color: var(--fg); }
.pk-quote {
  margin: 8px 0 0;
  padding: 9px 12px;
  border-radius: 8px;
  background: var(--wash);
  font-size: 12.5px;
  color: var(--fg-2);
}

/* Work & Proposals: strictly read-only status rows */
.pk-steps {
  list-style: none;
  margin: 16px 0 0;
  padding: 0;
  display: grid;
  gap: 10px;
}
.pk-step {
  display: flex;
  align-items: center;
  gap: 12px;
  cursor: default;
}
.pk-step .pk-si {
  width: 16px;
  height: 16px;
  flex: none;
  display: grid;
  place-items: center;
}
.pk-step.done { color: var(--fg-2); }
.pk-step.done .pk-si { color: var(--ok); }
.pk-step.queued { color: var(--fg-3); }
.pk-step.queued .pk-si::before {
  content: "";
  width: 9px;
  height: 9px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1.5px var(--fg-3);
  opacity: 0.7;
}
.pk-step.run { font-weight: 560; }

.pk-pulse {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  flex: none;
  position: relative;
  display: inline-block;
}
.pk-pulse::after {
  content: "";
  position: absolute;
  inset: -4px;
  border-radius: 50%;
  border: 1.5px solid var(--accent);
  opacity: 0;
  animation: pk-ring 1.8s ease-out infinite;
}
@keyframes pk-ring {
  0% { transform: scale(0.5); opacity: 0.7; }
  100% { transform: scale(1.15); opacity: 0; }
}

.pk-acts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 18px;
}
.pk-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 13px;
  border-radius: 8px;
  font-weight: 560;
  font-size: 13px;
  white-space: nowrap;
  box-shadow: inset 0 0 0 1px var(--line-2);
  transition: background 120ms var(--ease);
}
.pk-btn:hover { background: var(--wash-2); }
.pk-btn.primary {
  background: var(--accent);
  color: var(--on-accent);
  box-shadow: none;
  font-weight: 620;
}
.pk-btn.primary:hover { background: color-mix(in srgb, var(--accent) 88%, var(--fg)); }
.pk-btn.quiet { box-shadow: none; color: var(--fg-2); }
.pk-btn:disabled { opacity: 0.45; cursor: default; pointer-events: none; }
.pk-spacer { flex: 1; }
.pk-link { color: var(--accent); font-weight: 560; }
.pk-link:hover { text-decoration: underline; }
.pk-declined-title { color: var(--fg-2); font-weight: 560; }

.pk-plan-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  font-size: 12.5px;
  font-weight: 550;
  color: var(--fg-2);
  transition: background 120ms var(--ease), color 120ms var(--ease);
}
.pk-plan-toggle:hover { background: var(--wash); color: var(--fg); }
.pk-plan-toggle[aria-checked="true"] {
  background: var(--accent-soft);
  color: var(--accent);
}
.pk-switch-track {
  width: 28px;
  height: 16px;
  border-radius: 999px;
  background: var(--line-2);
  position: relative;
  flex: none;
  transition: background 120ms var(--ease);
}
.pk-switch-track::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--raise);
  transition: transform 120ms var(--ease);
}
.pk-plan-toggle[aria-checked="true"] .pk-switch-track { background: var(--accent); }
.pk-plan-toggle[aria-checked="true"] .pk-switch-track::after { transform: translateX(12px); }

/* Decision */
.pk-opts { display: grid; gap: 8px; margin-top: 16px; }
.pk-opt {
  display: grid;
  grid-template-columns: 16px 1fr;
  gap: 2px 12px;
  padding: 12px 14px;
  border-radius: 10px;
  box-shadow: inset 0 0 0 1px var(--line);
  width: 100%;
  transition: background 120ms var(--ease);
}
.pk-opt:hover { background: var(--wash); }
.pk-opt .pk-radio {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1.5px var(--line-2);
  margin-top: 2px;
}
.pk-opt b { font-weight: 620; }
.pk-opt em {
  font: 500 11.5px/1 var(--sans);
  color: var(--fg-3);
  margin-left: 8px;
}
.pk-opt small { grid-column: 2; font-size: 13px; color: var(--fg-2); }
.pk-opt[aria-pressed="true"] {
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1.5px var(--accent);
}
.pk-opt[aria-pressed="true"] .pk-radio {
  box-shadow: inset 0 0 0 5px var(--accent);
}

/* Scope checklist: real checkboxes */
.pk-checks { display: grid; margin-top: 12px; }
.pk-check {
  display: grid;
  grid-template-columns: 18px 1fr;
  gap: 1px 12px;
  padding: 11px 0;
  border-top: 1px solid var(--line);
  cursor: pointer;
}
.pk-check:first-child { border-top: 0; }
.pk-check input[type="checkbox"] {
  appearance: none;
  width: 18px;
  height: 18px;
  margin: 1px 0 0;
  border-radius: 5px;
  box-shadow: inset 0 0 0 1.5px var(--line-2);
  display: grid;
  place-items: center;
  cursor: pointer;
  background: transparent;
  transition: background 120ms var(--ease);
}
.pk-check input[type="checkbox"]:hover { box-shadow: inset 0 0 0 1.5px var(--accent); }
.pk-check input[type="checkbox"]:checked { background: var(--accent); box-shadow: none; }
.pk-check input[type="checkbox"]:checked::after {
  content: "";
  width: 9px;
  height: 5px;
  border-left: 2px solid var(--on-accent);
  border-bottom: 2px solid var(--on-accent);
  rotate: -45deg;
  translate: 0 -1px;
}
.pk-check b { font-weight: 600; }
.pk-check small { grid-column: 2; font-size: 13px; color: var(--fg-2); }

/* Comparison */
.pk-cmp {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-top: 16px;
}
.pk-col {
  border-radius: 10px;
  box-shadow: inset 0 0 0 1px var(--line);
  padding: 16px;
  display: flex;
  flex-direction: column;
}
.pk-col.picked {
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1.5px var(--accent);
}
.pk-col h4 { margin: 0 0 12px; font-size: 14.5px; font-weight: 620; }
.pk-col dl { margin: 0 0 16px; display: grid; gap: 10px; flex: 1; }
.pk-col dt {
  font: 600 10.5px/1 var(--sans);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--fg-3);
  margin-bottom: 3px;
}
.pk-col dd { margin: 0; font-size: 13px; }
.pk-col .pk-btn { justify-content: center; }

/* Question */
.pk-textarea {
  display: block;
  width: 100%;
  min-height: 84px;
  margin-top: 14px;
  padding: 10px 12px;
  border: 0;
  border-radius: 10px;
  background: var(--card);
  box-shadow: inset 0 0 0 1px var(--line-2);
  resize: vertical;
  line-height: 1.5;
}
.pk-textarea:focus { outline: none; box-shadow: inset 0 0 0 1.5px var(--accent); }
.pk-textarea::placeholder { color: var(--fg-3); }
.pk-answer {
  margin: 14px 0 0;
  padding: 10px 14px;
  border-left: 2px solid var(--accent);
  color: var(--fg);
  white-space: pre-wrap;
}

/* Live progress: strictly read-only rows */
.pk-agents { display: grid; margin-top: 6px; }
.pk-agent {
  display: grid;
  grid-template-columns: 16px 1fr auto;
  gap: 1px 12px;
  align-items: baseline;
  padding: 12px 0;
  border-top: 1px solid var(--line);
  cursor: default;
}
.pk-agent:first-child { border-top: 0; }
.pk-agent .pk-si {
  width: 16px;
  height: 16px;
  display: grid;
  place-items: center;
  align-self: center;
  grid-row: 1 / 3;
}
.pk-agent.done .pk-si { color: var(--ok); }
.pk-agent.queued .pk-si::before {
  content: "";
  width: 9px;
  height: 9px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1.5px var(--fg-3);
  opacity: 0.7;
}
.pk-agent b { font-weight: 600; }
.pk-agent small { grid-column: 2; font-size: 13px; color: var(--fg-2); }
.pk-agent.queued b, .pk-agent.queued small { color: var(--fg-3); font-weight: 500; }
.pk-agent time {
  font: 400 12px/1.6 var(--mono);
  color: var(--fg-3);
  grid-row: 1 / 3;
  grid-column: 3;
  align-self: center;
  font-variant-numeric: tabular-nums;
}

/* Formulas */
.pk-formula-block {
  display: block;
  margin: 14px 0;
  overflow-x: auto;
  text-align: center;
}
.pk-formula-inline { display: inline-block; }
.pk-formula-fallback {
  font-family: var(--mono);
  font-size: 12.5px;
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--wash);
  color: var(--red);
}

/* CodeView & diffs */
.pk-code {
  border-radius: 12px;
  background: var(--raise);
  box-shadow: 0 0 0 1px var(--line);
  overflow: hidden;
}
.pk-code + .pk-code, .pk-card + .pk-code, .pk-code + .pk-card { margin-top: 12px; }
.pk-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 14px;
  background: var(--page);
  border-bottom: 1px solid var(--line);
  font: 560 12.5px/1.4 var(--mono);
  color: var(--fg-2);
}
.pk-code-lang {
  font: 600 10.5px/1 var(--sans);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--fg-3);
}
.pk-code-pre {
  margin: 0;
  padding: 10px 0;
  overflow-x: auto;
  font: 400 12.5px/1.6 var(--mono);
  color: var(--fg);
}
.pk-code-line {
  display: flex;
  align-items: baseline;
  padding: 0 14px 0 0;
  min-width: max-content;
}
.pk-code-line.add { background: color-mix(in srgb, var(--ok) 14%, transparent); }
.pk-code-line.del { background: color-mix(in srgb, var(--red) 14%, transparent); }
.pk-code-ln {
  width: 44px;
  padding: 0 10px 0 8px;
  text-align: right;
  color: var(--fg-3);
  user-select: none;
  flex: none;
  font-variant-numeric: tabular-nums;
}
.pk-code-sign {
  width: 18px;
  text-align: center;
  color: var(--fg-3);
  user-select: none;
  flex: none;
}
.pk-code-line.add .pk-code-sign { color: var(--ok); }
.pk-code-line.del .pk-code-sign { color: var(--red); }
.pk-code-text { white-space: pre; flex: 1; }
.pk-code-shiki pre.shiki {
  margin: 0;
  padding: 12px 14px;
  overflow-x: auto;
  font: 400 12.5px/1.6 var(--mono);
  background: transparent !important;
}
[data-theme="dark"] .shiki,
[data-theme="dark"] .shiki span {
  color: var(--shiki-dark) !important;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .shiki,
  :root:not([data-theme="light"]) .shiki span {
    color: var(--shiki-dark) !important;
  }
}

@media (prefers-reduced-motion: reduce) {
  .pk-pulse::after { animation: none; }
  .pk-btn, .pk-opt, .pk-check input[type="checkbox"], .pk-plan-toggle, .pk-switch-track, .pk-switch-track::after {
    transition: none;
  }
}
@media (max-width: 520px) {
  .pk-cmp { grid-template-columns: 1fr; }
  .pk-page { padding: 20px 14px 72px; }
  .pk-card { padding: 16px; }
}
`.trim();
