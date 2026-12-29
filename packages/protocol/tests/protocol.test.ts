import assert from "node:assert/strict";
import test from "node:test";
import {
  CollectionSchema,
  FeedbackBatchSchema,
  NotificationItemSchema,
  OriginRelativeHrefSchema,
  ReactionSchema,
  SearchDocumentSchema,
  THEME_PRESETS,
  deriveLiveness,
  escapeInlineStyleCss,
  resolveNamespace,
  resolveThemePalettes,
  resolveThreadIncludeInReview,
} from "../src/index.ts";

void test("OriginRelativeHrefSchema accepts single-slash paths and rejects absolute or protocol-relative URLs", () => {
  assert.equal(
    OriginRelativeHrefSchema.parse("/a/demo?t=1#h"),
    "/a/demo?t=1#h",
  );
  assert.throws(() =>
    OriginRelativeHrefSchema.parse("http://127.0.0.1:4747/a/1"),
  );
  assert.throws(() => OriginRelativeHrefSchema.parse("//evil.example/a/1"));
  assert.throws(() => OriginRelativeHrefSchema.parse("relative/path"));
  assert.throws(() => OriginRelativeHrefSchema.parse("/bad\nheader"));
});

void test("resolveNamespace falls back to providerId and validates safe tags", () => {
  assert.equal(resolveNamespace(undefined, "pair"), "pair");
  assert.equal(resolveNamespace("my-app.v1", "artifact"), "my-app.v1");
  assert.throws(() => resolveNamespace("bad space", "pair"));
});

void test("deriveLiveness derives live, offline, and archived strictly from lease and upstream state", () => {
  const now = Date.parse("2026-12-09T12:00:00.000Z");
  const activeLease = {
    holderId: "agent-1",
    cli: "claude-code",
    startedAt: "2026-12-09T11:55:00.000Z",
    expiresAt: "2026-12-09T12:05:00.000Z",
  };
  const expiredLease = {
    ...activeLease,
    expiresAt: "2026-12-09T11:59:59.000Z",
  };

  assert.equal(deriveLiveness({ lease: activeLease, nowMs: now }), "live");
  assert.equal(deriveLiveness({ lease: expiredLease, nowMs: now }), "offline");
  assert.equal(deriveLiveness({ lease: null, nowMs: now }), "offline");
  assert.equal(
    deriveLiveness({
      lease: activeLease,
      upstreamReachable: false,
      nowMs: now,
    }),
    "offline",
  );
  assert.equal(
    deriveLiveness({ lease: activeLease, archived: true, nowMs: now }),
    "archived",
  );
  assert.equal(
    deriveLiveness({ lease: activeLease, scratch: true, nowMs: now }),
    "live",
  );
  assert.equal(
    deriveLiveness({ lease: null, scratch: true, nowMs: now }),
    "archived",
  );
  assert.equal(
    deriveLiveness({
      lease: null,
      scratch: true,
      hasActiveReviewerState: true,
      nowMs: now,
    }),
    "offline",
  );
});

void test("theme engine defaults to Catppuccin Latte/Mocha, supports all 5 presets, and escapes </style>", () => {
  const defaultTheme = resolveThemePalettes();
  assert.equal(defaultTheme.preset, "catppuccin");
  assert.equal(defaultTheme.light.accent, "#1e66f5");
  assert.equal(defaultTheme.dark.accent, "#89b4fa");
  assert.equal(Object.keys(THEME_PRESETS).length, 5);

  const custom = resolveThemePalettes({
    preset: "tokyo-night",
    mode: "dark",
    dark: { accent: "#ff00aa" },
  });
  assert.equal(custom.dark.accent, "#ff00aa");
  assert.equal(custom.dark.page, "#1a1b26");

  assert.equal(
    escapeInlineStyleCss(
      "body { color: red; }</STYLE><script>alert(1)</script>",
    ),
    "body { color: red; }<\\/STYLE><script>alert(1)</script>",
  );
});

function srgbChannelToLinear(channel: number): number {
  const s = channel / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = srgbChannelToLinear(Number.parseInt(clean.slice(0, 2), 16));
  const g = srgbChannelToLinear(Number.parseInt(clean.slice(2, 4), 16));
  const b = srgbChannelToLinear(Number.parseInt(clean.slice(4, 6), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

void test("theme presets meet WCAG contrast floors for fg-3, rose-pine dark ok, and tokyo-night light", () => {
  for (const preset of Object.values(THEME_PRESETS)) {
    for (const mode of ["light", "dark"] as const) {
      const tokens = preset[mode];
      assert.ok(
        contrastRatio(tokens["fg-3"], tokens.card) >= 4.2,
        `${preset.id}.${mode} --fg-3 on --card below 4.2`,
      );
      assert.notEqual(
        tokens.warn,
        tokens.note,
        `${preset.id}.${mode} --warn must stay distinct from --note`,
      );
    }
  }
  assert.equal(THEME_PRESETS.catppuccin.light.warn, "#df8e1d");
  assert.equal(THEME_PRESETS.catppuccin.dark.warn, "#f9e2af");
  const rpDark = THEME_PRESETS["rose-pine"].dark;
  assert.ok(contrastRatio(rpDark.ok, rpDark.raise) >= 4.5);
  const tnLight = THEME_PRESETS["tokyo-night"].light;
  assert.ok(contrastRatio(tnLight["fg-2"], tnLight.card) >= 4.5);
  assert.ok(contrastRatio(tnLight.accent, tnLight.card) >= 4.5);
  assert.ok(contrastRatio(tnLight.red, tnLight.card) >= 4.5);
});

void test("FeedbackBatch and Collection stay generic with optional intent and metadata", () => {
  const withoutIntent = FeedbackBatchSchema.parse({
    id: "fb-1",
    targetId: "a-1",
    revision: 1,
    items: [],
    createdAt: "2026-12-09T12:00:00.000Z",
  });
  assert.equal(withoutIntent.intent, undefined);

  const withCustomIntent = FeedbackBatchSchema.parse({
    id: "fb-2",
    targetId: "a-1",
    revision: 1,
    intent: "ship-now",
    items: [],
    createdAt: "2026-12-09T12:00:00.000Z",
  });
  assert.equal(withCustomIntent.intent, "ship-now");

  const collection = CollectionSchema.parse({
    id: "col-1",
    title: "Design Review",
    round: 1,
    metadata: { phase: "iterate", owner: "design" },
    pages: [],
    createdAt: "2026-12-09T12:00:00.000Z",
    updatedAt: "2026-12-09T12:00:00.000Z",
  });
  assert.deepEqual(collection.metadata, { phase: "iterate", owner: "design" });
});

void test("NotificationItem and SearchDocument enforce origin-relative URLs and defaults", () => {
  const notif = NotificationItemSchema.parse({
    id: "n-1",
    providerId: "pair",
    namespace: "pair",
    targetId: "s-1",
    title: "Reply",
    summary: "Agent answered",
    category: "reply",
    href: "/s/s-1/p/design#t-1",
    fallbackHref: "/s/s-1",
    createdAt: "2026-12-09T12:00:00.000Z",
  });
  assert.equal(notif.unread, true);

  const doc = SearchDocumentSchema.parse({
    id: "d-1",
    providerId: "artifact",
    namespace: "my-app",
    targetId: "a-1",
    title: "API Spec",
    body: "REST endpoints",
    href: "/a/a-1",
    updatedAt: "2026-12-09T12:00:00.000Z",
  });
  assert.equal(doc.tier, "live");
});

void test("reactions accept one Unicode emoji including joined sequences", () => {
  for (const emoji of ["🚀", "👩🏽‍💻", "🇯🇵", "1️⃣", "❤️"]) {
    assert.equal(ReactionSchema.parse(emoji), emoji);
  }
  for (const invalid of ["", "ship", "🚀🔥", " 🚀", "🚀\n"]) {
    assert.equal(ReactionSchema.safeParse(invalid).success, false);
  }
});

void test("resolveThreadIncludeInReview excludes unanswered agent-only threads until the reviewer replies", () => {
  const baseThread = {
    id: "thr-ask-1",
    targetId: "t-1",
    revision: 1,
    anchor: { type: "page" as const },
    state: "unread" as const,
    messages: [
      {
        id: "m-1",
        author: "agent" as const,
        text: "Should we use option A or B?",
        createdAt: "2026-12-27T10:00:00.000Z",
      },
    ],
    createdAt: "2026-12-27T10:00:00.000Z",
    updatedAt: "2026-12-27T10:00:00.000Z",
  };
  assert.equal(resolveThreadIncludeInReview(baseThread, undefined), false);

  const answeredThread = {
    ...baseThread,
    state: "waiting" as const,
    messages: [
      ...baseThread.messages,
      {
        id: "m-2",
        author: "reviewer" as const,
        text: "Use option A",
        createdAt: "2026-12-27T10:01:00.000Z",
      },
    ],
    updatedAt: "2026-12-27T10:01:00.000Z",
  };
  assert.equal(resolveThreadIncludeInReview(answeredThread, undefined), true);
  assert.equal(
    resolveThreadIncludeInReview(baseThread, { includeInReview: true }),
    true,
  );
});
