import assert from "node:assert/strict";
import test from "node:test";
import {
  NotificationItemSchema,
  OriginRelativeHrefSchema,
  PlanBundleSchema,
  SearchDocumentSchema,
  THEME_PRESETS,
  deriveLiveness,
  escapeInlineStyleCss,
  formatThemeCss,
  getPhaseSendIntents,
  resolveNamespace,
  resolveThemePalettes,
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

  const css = formatThemeCss({ preset: "rose-pine" });
  assert.match(css, /--accent: #286983;/);
  assert.match(css, /--accent: #9ccfd8;/);

  assert.equal(
    escapeInlineStyleCss(
      "body { color: red; }</STYLE><script>alert(1)</script>",
    ),
    "body { color: red; }<\\/STYLE><script>alert(1)</script>",
  );
});

void test("getPhaseSendIntents tailors default and options across iterate, plan, and build phases", () => {
  const iter = getPhaseSendIntents("iterate");
  assert.equal(iter.length, 3);
  assert.equal(iter.find((o) => o.isDefault)?.id, "keep-iterating");

  const plan = getPhaseSendIntents("plan");
  assert.equal(plan.find((o) => o.isDefault)?.id, "update-plan");

  const build = getPhaseSendIntents("build");
  assert.equal(build.find((o) => o.isDefault)?.id, "keep-building");
});

void test("NotificationItem, SearchDocument, and PlanBundle enforce origin-relative URLs and zero open decisions", () => {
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

  const plan = PlanBundleSchema.parse({
    collectionId: "s-1",
    title: "v1 plan",
    round: 3,
    agreedHtml: "<p>Agreed</p>",
    pages: [
      { id: "spec", title: "Spec", kind: "html", content: "<p>Done</p>" },
    ],
    openDecisionCount: 0,
    generatedAt: "2026-12-09T12:00:00.000Z",
  });
  assert.equal(plan.openDecisionCount, 0);
  assert.throws(() =>
    PlanBundleSchema.parse({ ...plan, openDecisionCount: 2 }),
  );
});
