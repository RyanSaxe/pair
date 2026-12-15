---
name: pair
description: "Run an interactive pair session in rounds of browser pages for planning, design review, or build review through pair-mcp."
disable-model-invocation: true
---

# pair

Drive every pair session through `pair-mcp` tools. Publish a round, wait for
reviewer feedback, update Agreed, and publish the next round or start building.

## Starting a session

1. Call `create_collection` with `providerId: "pair"`, `title`, and optional
   initial `metadata: { phase: "iterate", agreed }` and `pages`.
2. Give the returned URL to the user in one short line.
3. Call `list_collections` or `search_all` to locate an existing session when
   resuming work.

## Phases

Every session runs in one of three phases: `iterate`, `plan`, or `build`.
Transition phases with `update_collection` passing `metadata: { phase }`.

- In `iterate`, explore options and ask clear decisions. Put each open choice in
  a TSX `Decision` component.
- In `plan`, publish a complete, self-contained plan snapshot. Remove every
  `Decision` control before calling `update_collection` with
  `metadata: { phase: "plan" }`. That call verifies zero open decisions and
  returns `planBundle`, `handoffPrompt`, and `planUrl`.
- In `build`, implement the settled plan and publish review pages showing the
  behavior change, critical diffs with `CodeView`, verified command output or
  test counts, and trade-offs.

## Publishing rounds, pages, and Agreed

1. Update Agreed first with `update_collection` passing `metadata: { agreed }`
   whenever choices settle or scope changes. Use `task`
   (`{ title, summary?, eyebrow? }`) and `items` (`[{ id?, title, detail? }]`).
   Passing `items` replaces the full list by default. Pass `replace: false`
   inside `agreed` (`metadata: { agreed: { items: [...], replace: false } }`) to
   append items without dropping settled ones.
2. Publish or revise each round page with `create_artifact` passing
   `collectionId`, `pageId`, `title`, `kind` (`"html"` or `"tsx"`), and
   `content` (or batch pages in `update_collection` with `round` and `pages`).
   Collection pages use the artifact ID `<collectionId>--<pageId>`. Update an
   existing page by calling `read_artifact` with
   `artifactId: "<collectionId>--<pageId>"` and then `update_artifact` with
   `id: "<collectionId>--<pageId>"`.
3. For TSX pages, import built-in components from `"@/ui"` (`Page`, `Section`,
   `Card`, `Callout`, `Decision`, `Checklist`, `CodeView`, `Formula`, `Chart`,
   `Diagram`, `Plot`, `Tabs`, `Sources`, `Steps`) and read the MCP resource
   `pair://references/components.md` for exact props.
4. Call `set_status` with `targetId: collectionId` during multi-step work and
   set `state: "done"` when the round is ready.
5. Write plain, direct sentences in pages, Agreed items, and replies. Do not use
   em dashes, prose semicolons, or filler openings. Split compound sentences
   into two short sentences.

## Feedback, threads, and proposals

1. Call `read_feedback` with `targetId: collectionId` when feedback arrives.
2. Update Agreed first, publish the revised round, then close the batch with
   `reply_feedback` (`outcome: "updated"`, `"answered"`, or `"acknowledged"`).
3. Call `read_thread` to inspect inline threads and answer concisely with
   `reply_thread` (or pass `ack: true` when the next round addresses it).
4. Record distinct chunks of follow-up work via `update_collection` with
   `metadata: { proposals }` as an array of
   `{ id?, title, delivers, steps?, recommend?, planItFirst? }` objects
   (`steps`: `string[]`, `recommend`: `"here" | "sub-session" | "new-agent"`,
   `planItFirst`: `boolean`).
5. Follow any `guidance` returned by `pair-mcp` tool responses after each step.
