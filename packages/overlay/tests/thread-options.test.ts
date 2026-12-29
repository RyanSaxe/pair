import assert from "node:assert/strict";
import test from "node:test";
import { windowSnippetAroundMatch } from "../src/workbench/workbenchModel.ts";
import { resolveActiveThreadOptions } from "../src/workbench/workbenchSnippets.ts";

void test("resolveActiveThreadOptions shows initial Ask options and keeps them hidden after answer or follow-up reply", () => {
  const options = [
    { id: "pg", label: "Postgres" },
    { id: "sqlite", label: "SQLite" },
  ];
  const askMsg = { author: "agent" as const };

  // (a) Initial Ask shows options
  assert.deepEqual(
    resolveActiveThreadOptions({
      resolved: false,
      options,
      messages: [askMsg],
    }),
    options,
  );

  // (b) After reviewer selects an option (or replies plainly), options stay hidden
  assert.deepEqual(
    resolveActiveThreadOptions({
      resolved: false,
      options,
      messages: [askMsg, { author: "reviewer", selectedOptionId: "pg" }],
    }),
    [],
  );
  assert.deepEqual(
    resolveActiveThreadOptions({
      resolved: false,
      options,
      messages: [askMsg, { author: "reviewer" }],
    }),
    [],
  );

  // (c) After agent posts a plain follow-up reply_thread (even across paginated history), old options stay hidden
  assert.deepEqual(
    resolveActiveThreadOptions({
      resolved: false,
      options,
      messages: [
        askMsg,
        { author: "reviewer", selectedOptionId: "pg" },
        { author: "agent" },
      ],
    }),
    [],
  );
  assert.deepEqual(
    resolveActiveThreadOptions({
      resolved: false,
      options,
      messages: [{ author: "agent" }],
      hasOlderMessages: true,
    }),
    [],
  );
  assert.deepEqual(
    resolveActiveThreadOptions({
      resolved: true,
      options,
      messages: [askMsg],
    }),
    [],
  );
});

void test("windowSnippetAroundMatch keeps leading context tight so matched terms stay visible", () => {
  const longLead =
    "A very long introductory paragraph explaining background context before the \uE000target\uE001 term appears here";
  const windowed = windowSnippetAroundMatch(longLead, "target");
  assert.ok(windowed.startsWith("…"));
  assert.ok(windowed.indexOf("\uE000target\uE001") <= 16);
});
