import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSessionRoute,
  parseSameSessionRoute,
} from "../src/shared/routes.ts";
import type { ParsedSessionRoute } from "../src/shared/routes.ts";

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
