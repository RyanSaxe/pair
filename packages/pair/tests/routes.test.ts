import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSessionRoute,
  parseSameSessionRoute,
} from "../src/shared/routes.ts";
import type { ParsedSessionRoute } from "../src/shared/routes.ts";
import {
  fetchText,
  makeLiveLease,
  pressSend,
  startPairHarness,
} from "./helpers.ts";

void test("parseSameSessionRoute parses latest, round snapshot, and invalid routes accurately", () => {
  const cases: ReadonlyArray<
    readonly [string, string, ParsedSessionRoute | null]
  > = [
    ["/s/ses-1", "ses-1", { view: "agreed" }],
    ["/s/ses-1/agreed", "ses-1", { view: "agreed" }],
    ["/s/ses-1/work", "ses-1", { view: "work" }],
    ["/s/ses-1/p/overview", "ses-1", { view: "page", page: "overview" }],
    ["/s/ses-1/p/my%20page", "ses-1", { view: "page", page: "my page" }],
    ["/s/ses-1/r/1", "ses-1", { view: "agreed", round: 1 }],
    ["/s/ses-1/r/2/agreed", "ses-1", { view: "agreed", round: 2 }],
    ["/s/ses-1/r/2/work", "ses-1", { view: "work", round: 2 }],
    [
      "/s/ses-1/r/3/p/overview",
      "ses-1",
      { view: "page", page: "overview", round: 3 },
    ],
    [
      "/s/ses-1/r/12/p/api%2Fspec",
      "ses-1",
      { view: "page", page: "api/spec", round: 12 },
    ],
    // Rejections
    ["/s/other/r/1/agreed", "ses-1", null],
    ["/s/ses-1/r/0/agreed", "ses-1", null],
    ["/s/ses-1/r/abc/agreed", "ses-1", null],
    ["/s/ses-1/r/1/p/", "ses-1", null],
    ["/s/ses-1/r/1/unknown", "ses-1", null],
    ["/s/ses-1/r/1/p/overview/extra", "ses-1", null],
    ["/a/ses-1", "ses-1", null],
  ];

  for (const [pathname, sessionId, expected] of cases) {
    assert.deepEqual(
      parseSameSessionRoute(pathname, sessionId),
      expected,
      pathname,
    );
  }

  // Round-trip every built route back through parseSameSessionRoute
  for (const route of [
    { view: "agreed" },
    { view: "work" },
    { view: "page", page: "overview" },
    { view: "agreed", round: 1 },
    { view: "page", page: "overview", round: 2 },
  ] satisfies readonly ParsedSessionRoute[]) {
    const built = buildSessionRoute("ses-1", route);
    assert.deepEqual(parseSameSessionRoute(built, "ses-1"), route, built);
  }
});

void test("pair TSX pages emit data-url on #pair-revision-data, serve fresh data.json with no-store, and render kind=url pages safely", async (t) => {
  const h = await startPairHarness(t, "pair-routes-data-");
  await h.tools.create_collection({
    id: "dash-ses",
    title: "Live Dashboard Session",
    providerId: "pair",
    lease: makeLiveLease("codex"),
    pages: [
      {
        id: "metrics",
        title: "Metrics",
        kind: "tsx",
        content: `import { Page, useArtifactData } from "@/ui";
export default function Metrics() {
  const data = useArtifactData({ live: true });
  return <Page title="Metrics">{String(data.count ?? 0)}</Page>;
}`,
        data: { count: 1, label: "initial" },
      },
    ],
  });
  h.sessions.upsertPage("dash-ses", {
    id: "preview",
    title: "Local App",
    kind: "url",
    content: "http://127.0.0.1:4321/app",
  });

  const pageHtml = await fetchText(`${h.url}/s/dash-ses/p/metrics`);
  assert.match(
    pageHtml,
    /<script id="pair-revision-data" type="application\/json" data-url="\/s\/dash-ses\/p\/metrics\/data\.json">/,
  );
  assert.doesNotMatch(pageHtml, /<html[^>]*data-pair-preview="true"/);

  // Preview iframe requests stamp data-pair-preview="true" on <html> so the rail starts settled
  const previewPageHtml = await fetchText(
    `${h.url}/s/dash-ses/p/metrics?__pair_preview=1`,
  );
  assert.match(previewPageHtml, /<html[^>]*data-pair-preview="true"/);
  const previewAgreedHtml = await fetchText(
    `${h.url}/s/dash-ses/agreed?__pair_preview=1`,
  );
  assert.match(previewAgreedHtml, /<html[^>]*data-pair-preview="true"/);

  const dataRes1 = await fetch(`${h.url}/s/dash-ses/p/metrics/data.json`);
  assert.equal(dataRes1.status, 200);
  assert.equal(dataRes1.headers.get("cache-control"), "no-store");
  assert.deepEqual(await dataRes1.json(), { count: 1, label: "initial" });

  // Update the page's data in place and confirm /data.json serves fresh JSON immediately
  await h.tools.update_collection({
    collectionId: "dash-ses",
    pages: [
      {
        id: "metrics",
        title: "Metrics",
        kind: "tsx",
        content: `import { Page, useArtifactData } from "@/ui";
export default function Metrics() {
  const data = useArtifactData({ live: true });
  return <Page title="Metrics">{String(data.count ?? 0)}</Page>;
}`,
        data: { count: 42, label: "fresh" },
      },
    ],
  });

  const dataRes2 = await fetch(`${h.url}/s/dash-ses/p/metrics/data.json`);
  assert.equal(dataRes2.status, 200);
  assert.equal(dataRes2.headers.get("cache-control"), "no-store");
  assert.deepEqual(await dataRes2.json(), { count: 42, label: "fresh" });

  // kind: "url" page renders proxy iframe cleanly without crashing
  const urlPageHtml = await fetchText(`${h.url}/s/dash-ses/p/preview`);
  assert.match(urlPageHtml, /data-pair-url-page="1"/);
  assert.match(urlPageHtml, /<iframe src="\/a\/dash-ses--preview\/"/);

  const exportRes = await fetch(`${h.url}/api/pair/sessions/dash-ses/export`);
  assert.equal(exportRes.status, 200);
  const exportHtml = await exportRes.text();
  assert.match(exportHtml, /http:\/\/127\.0\.0\.1:4321\/app/);

  // /s/:id/plan renders TSX pages (not raw <pre><code> source) with kit, Agreed, and Tailwind CSS
  h.sessions.updatePhase("dash-ses", { phase: "plan" });
  h.sessions.updateAgreed("dash-ses", {
    items: [
      {
        id: "keep-metrics",
        title: "Keep live metrics",
        detail: "Serve fresh JSON on every update.",
        sourceLabel: "Thread 1",
        sourceQuote: "Let's keep live metrics",
      },
    ],
  });
  const planRes = await fetch(`${h.url}/s/dash-ses/plan`);
  assert.equal(planRes.status, 200);
  const planHtml = await planRes.text();
  assert.match(planHtml, /id="__pair_kit__"/);
  assert.match(planHtml, /\.pair-agreed-list/);
  assert.doesNotMatch(
    planHtml,
    /<pre[^>]*><code>import \{ Page, useArtifactData \}/,
  );
});

void test("missing Pair page routes redirect browser navigations to Agreed while preserving API 404s", async (t) => {
  const h = await startPairHarness(t, "pair-routes-missing-page-");
  await h.tools.create_collection({
    id: "audio-ses",
    title: "Interactive Artifacts",
    providerId: "pair",
    lease: makeLiveLease("codex"),
    pages: [
      {
        id: "r1-only",
        title: "Round 1 Only",
        kind: "html",
        content: "<h1>Kept in Round 1</h1>",
      },
      {
        id: "p6-studio-audio",
        title: "Studio Audio",
        kind: "html",
        content: "<h1>Old Audio Slug</h1>",
      },
    ],
  });
  // Rename p6-studio-audio in place in round 1, then advance to round 2.
  await h.tools.update_collection({
    collectionId: "audio-ses",
    replacePages: true,
    pages: [
      {
        id: "r1-only",
        title: "Round 1 Only",
        kind: "html",
        content: "<h1>Kept in Round 1</h1>",
      },
      {
        id: "studio-audio-v2",
        title: "Studio Audio v2",
        kind: "html",
        content: "<h1>Renamed Audio</h1>",
      },
    ],
  });
  pressSend(h, "audio-ses");
  await h.tools.update_collection({
    collectionId: "audio-ses",
    round: 2,
    replacePages: true,
    pages: [
      {
        id: "studio-audio-v2",
        title: "Studio Audio v2",
        kind: "html",
        content: "<h1>Round 2 Audio</h1>",
      },
    ],
  });

  // Page removed in place across all rounds redirects browser GETs to /s/:id/agreed
  const missingCases: ReadonlyArray<readonly [string, string]> = [
    ["/s/audio-ses/p/p6-studio-audio", "/s/audio-ses/agreed"],
    [
      "/s/audio-ses/p/p6-studio-audio?r=1&__pair_preview=1&rev=2",
      "/s/audio-ses/agreed?r=1&__pair_preview=1",
    ],
    ["/s/audio-ses/p/p6-studio-audio?r=99", "/s/audio-ses/agreed"],
    ["/s/audio-ses/r/1/p/p6-studio-audio", "/s/audio-ses/r/1/agreed"],
    ["/s/audio-ses/r/2/p/p6-studio-audio", "/s/audio-ses/agreed"],
    ["/s/audio-ses/r/99/p/p6-studio-audio", "/s/audio-ses/agreed"],
  ];
  for (const [reqPath, expectedLocation] of missingCases) {
    const res = await fetch(`${h.url}${reqPath}`, {
      redirect: "manual",
      headers: {
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    });
    assert.equal(res.status, 302, reqPath);
    assert.equal(res.headers.get("location"), expectedLocation, reqPath);
    assert.equal(res.headers.get("cache-control"), "no-store", reqPath);
    assert.equal(
      (res.headers.get("content-type") ?? "").includes("application/json"),
      false,
      reqPath,
    );
  }

  // Pages that still exist in an earlier round continue to render 200 HTML
  const fallbackRes = await fetch(`${h.url}/s/audio-ses/p/r1-only`, {
    redirect: "manual",
  });
  assert.equal(fallbackRes.status, 200);
  assert.match(await fallbackRes.text(), /Kept in Round 1/);

  // Explicit JSON clients, API endpoints, sub-assets, and unknown sessions still 404
  for (const [reqPath, headers] of [
    ["/s/audio-ses/p/p6-studio-audio", { Accept: "application/json" }],
    ["/api/pair/sessions/audio-ses/view?view=page&page=p6-studio-audio", {}],
    ["/s/audio-ses/p/p6-studio-audio/data.json", {}],
    ["/s/audio-ses/p/p6-studio-audio/module.js", {}],
    ["/s/does-not-exist/p/p6-studio-audio", {}],
  ] as const) {
    const res = await fetch(`${h.url}${reqPath}`, {
      redirect: "manual",
      headers,
    });
    assert.equal(res.status, 404, reqPath);
  }
});
