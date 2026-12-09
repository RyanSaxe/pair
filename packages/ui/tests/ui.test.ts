import assert from "node:assert/strict";
import test from "node:test";
import { THEME_PRESETS, THEME_PRESET_IDS } from "@pair/protocol";
import { createElement } from "react";
import {
  AgreedCard,
  CodeView,
  ComparisonCard,
  DecisionCard,
  Formula,
  LiveProgressCard,
  Page,
  ProposalCard,
  QuestionCard,
  ScopeChecklistCard,
  WorkCard,
  buildUiThemeCss,
  highlightCodeHtml,
  renderFormulaToMathMl,
  renderUiHtml,
} from "../src/index.ts";

void test("renders all 7 Fable v2 honest cards with read-only status rows and clean headers", () => {
  const agreedHtml = renderUiHtml({
    title: "Agreed",
    element: createElement(AgreedCard, {
      task: {
        title: "Ship pair 1.0",
        summary: "One hub serves every session.",
      },
      items: [
        {
          id: "bell",
          title: "One Bell, in the dock",
          detail: "Drafts count on Send and nowhere else.",
          badge: "New",
          sourceLabel: "Your note in Round 31",
          sourceQuote: "One Bell only.",
        },
        {
          id: "theme",
          title: "Catppuccin is the default theme",
          badge: "Updated",
        },
        {
          id: "topbar",
          title: "No top bar",
          detail: "A page starts at the top edge of the window.",
        },
      ],
    }),
  });
  assert.match(agreedHtml, /Current task/);
  assert.match(agreedHtml, /<span class="pk-sig">New<\/span>/);
  assert.match(agreedHtml, /<span class="pk-sig">Updated<\/span>/);
  const sigCount = agreedHtml.match(/class="pk-sig"/g)?.length ?? 0;
  assert.equal(sigCount, 2);

  const workHtml = renderUiHtml({
    title: "Work",
    element: createElement(WorkCard, {
      title: "Build the left rail shell",
      subtitle: "Claude Code builds it in this session.",
      steps: [
        { label: "Rail layout", status: "done" },
        { label: "Theme switcher", status: "running" },
        { label: "Phone drawer", status: "queued" },
      ],
    }),
  });
  assert.doesNotMatch(workHtml, /<input\b/i);
  assert.match(workHtml, /Running<\/span>/);
  assert.match(workHtml, /data-status="done"/);
  assert.match(workHtml, /data-status="running"/);
  assert.match(workHtml, /data-status="queued"/);

  const proposalOpenHtml = renderUiHtml({
    title: "Proposal",
    element: createElement(ProposalCard, {
      id: "prop-bell",
      title: "Move the dock Bell into overlay",
      steps: ["Move markup", "Check 375px"],
      planItFirst: true,
    }),
  });
  assert.doesNotMatch(proposalOpenHtml, /<input\b/i);
  assert.match(proposalOpenHtml, /Start here/);
  assert.match(proposalOpenHtml, /Sub-session/);
  assert.match(proposalOpenHtml, /New agent/);
  assert.match(proposalOpenHtml, /Decline/);
  assert.match(proposalOpenHtml, /Plan it first/);
  assert.match(proposalOpenHtml, /role="switch"[^>]*aria-checked="true"/);
  assert.doesNotMatch(proposalOpenHtml, /Running<\/span>/);

  const proposalActiveHtml = renderUiHtml({
    title: "Proposal running",
    element: createElement(ProposalCard, {
      id: "prop-bell",
      title: "Move the dock Bell into overlay",
      steps: ["Move markup", "Check 375px"],
      state: "sub",
    }),
  });
  assert.match(proposalActiveHtml, /Running<\/span>/);
  assert.doesNotMatch(proposalActiveHtml, /Start here/);

  const decisionHtml = renderUiHtml({
    title: "Decision",
    element: createElement(DecisionCard, {
      id: "old-round-notes",
      title: "What happens to notes on an older round?",
      selectedValue: "open",
      options: [
        {
          value: "open",
          label: "Notes stay open",
          description: "Annotate any round.",
          recommended: true,
        },
        {
          value: "readonly",
          label: "Old rounds are read-only",
        },
      ],
    }),
  });
  assert.match(decisionHtml, /data-choice="old-round-notes"/);
  assert.match(decisionHtml, /data-value="open"/);
  assert.match(decisionHtml, /<em>Recommended<\/em>/);
  assert.doesNotMatch(decisionHtml, /1 choice/i);
  assert.doesNotMatch(decisionHtml, /class="pk-sig"/);

  const checklistHtml = renderUiHtml({
    title: "Scope",
    element: createElement(ScopeChecklistCard, {
      id: "milestone-1",
      title: "Which parts ship first?",
      items: [
        { value: "rail", label: "Left rail", checked: true },
        { value: "theme", label: "Custom theme file", checked: false },
      ],
    }),
  });
  assert.match(checklistHtml, /<input type="checkbox"/);
  assert.match(checklistHtml, /data-checklist="milestone-1"/);
  assert.doesNotMatch(checklistHtml, /of 2 selected/i);

  const comparisonHtml = renderUiHtml({
    title: "Comparison",
    element: createElement(ComparisonCard, {
      id: "start-mode",
      title: "Where does a Start run?",
      selectedValue: "sub",
      rows: [
        { key: "who", label: "Who builds" },
        { key: "fit", label: "Fits" },
      ],
      columns: [
        {
          value: "here",
          title: "This session",
          cells: { who: "Same agent", fit: "Small changes" },
        },
        {
          value: "sub",
          title: "Sub-session",
          cells: { who: "Child agent", fit: "Longer work" },
        },
      ],
    }),
  });
  assert.match(comparisonHtml, /Choose this session/);
  assert.match(comparisonHtml, /Chosen<\/button>/);

  const questionHtml = renderUiHtml({
    title: "Question",
    element: createElement(QuestionCard, {
      id: "phone-rail",
      title: "What should the rail show first on a phone?",
    }),
  });
  assert.match(questionHtml, /<textarea[^>]*data-question="phone-rail"/);
  assert.match(questionHtml, /Save answer/);
  assert.doesNotMatch(questionHtml, /optional/i);

  const progressHtml = renderUiHtml({
    title: "Progress",
    element: createElement(
      Page,
      { title: "Round 32" },
      createElement(LiveProgressCard, {
        title: "Round 32",
        rows: [
          { name: "Agreed", detail: "Published", status: "done" },
          {
            name: "Design system",
            detail: "Checking contrast",
            status: "running",
            elapsedSeconds: 78,
          },
          {
            name: "Workflow",
            detail: "Writing round",
            status: "running",
            elapsedSeconds: 42,
          },
          { name: "Search", detail: "Queued", status: "queued" },
        ],
      }),
    ),
  });
  assert.doesNotMatch(progressHtml, /<input\b/i);
  assert.match(progressHtml, /<time>1m 18s<\/time>/);
  assert.match(progressHtml, /<time>42s<\/time>/);
});

void test("renderFormulaToMathMl and Formula render offline MathML and fall back safely on invalid TeX", () => {
  const inlineMath = renderFormulaToMathMl("E = mc^2", false);
  assert.match(inlineMath, /<math\b/);
  assert.match(inlineMath, /<msup>/);

  const displayHtml = renderUiHtml({
    title: "Formula",
    element: createElement(Formula, {
      tex: "\\frac{1}{\\sqrt{2\\pi}}",
      display: true,
    }),
  });
  assert.match(displayHtml, /pk-formula-block/);
  assert.match(displayHtml, /display="block"/);

  const fallback = renderFormulaToMathMl("\\noSuchMacro{<script>}", false);
  assert.match(fallback, /pk-formula-fallback/);
  assert.match(fallback, /data-formula-error="true"/);
  assert.doesNotMatch(fallback, /<script>/);
});

void test("CodeView emits .pk-code-ln and .pk-code-sign gutter spans and supports Shiki highlighting", async () => {
  const diffHtml = renderUiHtml({
    title: "Diff",
    element: createElement(CodeView, {
      title: "src/example.ts",
      language: "ts",
      before: "const a = 1;\nconst b = 2;",
      after: "const a = 1;\nconst b = 3;\nconst c = 4;",
    }),
  });
  assert.match(diffHtml, /class="pk-code-ln"/);
  assert.match(diffHtml, /class="pk-code-sign"[^>]*>-<\/span>/);
  assert.match(diffHtml, /class="pk-code-sign"[^>]*>\+<\/span>/);
  assert.match(diffHtml, /data-diff-kind="del"/);
  assert.match(diffHtml, /data-diff-kind="add"/);

  const shikiHtml = await highlightCodeHtml({
    code: "export const answer = 42;",
    lang: "ts",
  });
  assert.match(shikiHtml, /class="shiki shiki-themes/);
  assert.match(shikiHtml, /catppuccin-latte/);
  assert.match(shikiHtml, /catppuccin-mocha/);

  const highlightedView = renderUiHtml({
    title: "Highlighted",
    element: createElement(CodeView, {
      title: "answer.ts",
      highlightedHtml: shikiHtml,
    }),
  });
  assert.match(highlightedView, /pk-code-shiki/);
});

void test("buildUiThemeCss covers all 5 presets and renderUiHtml escapes </style> and injects overlay", () => {
  for (const presetId of THEME_PRESET_IDS) {
    const css = buildUiThemeCss({ preset: presetId });
    const preset = THEME_PRESETS[presetId];
    assert.match(css, new RegExp(`--accent: ${preset.light.accent};`));
    assert.match(css, new RegExp(`--accent: ${preset.dark.accent};`));
    assert.match(css, /--line:/);
    assert.match(css, /--line-2:/);
    assert.match(css, /--wash:/);
    assert.match(css, /--wash-2:/);
    assert.match(css, /--accent-soft:/);
    assert.match(css, /--shadow-pop:/);
    assert.match(css, /--shadow-ink:/);
  }

  const doc = renderUiHtml({
    title: "Safe <Title>",
    element: createElement(Page, { title: "Hello" }),
    theme: { preset: "rose-pine", mode: "dark" },
    overlayScriptUrl: "/overlay.js",
    extraCss: "body { color: red; }</style><script>alert(1)</script>",
  });
  assert.match(doc, /data-theme-preset="rose-pine"/);
  assert.match(doc, /data-theme="dark"/);
  assert.match(doc, /<title>Safe &lt;Title&gt;<\/title>/);
  assert.match(doc, /<\\\/style><script>alert\(1\)<\/script>/);
  assert.match(doc, /<script src="\/overlay\.js" defer><\/script>/);
});
