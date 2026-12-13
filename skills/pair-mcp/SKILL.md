---
name: pair-mcp
description: "Build, update, and iterate on interactive browser artifacts and live local app previews through the pair MCP tools whenever visual review, inline discussion, or structured feedback helps the user."
---

# Using pair over MCP

Use the pair MCP tools when a task benefits from a browser surface that the user
can inspect, annotate, and reply to. Examples include interactive HTML or TSX
artifacts, design comparisons, architecture diagrams, data explorers, and live
local web applications.

Read the components reference resource at
`pair://skills/pair-mcp/references/components.md` before authoring pages that
use opt-in `@/ui` components or theme CSS variables. `Callout` accepts only
`tone="accent"`, `"ok"`, `"warn"`, or `"danger"` (never `"info"` or
`"warning"`). For plain HTML artifacts, use injected `:root` CSS variables such
as `var(--page)`, `var(--card)`, `var(--fg)`, and `var(--accent)` instead of
hardcoded light-mode colors so dark mode stays readable.

## Writing prose

Write plain, direct sentences in artifacts, headings, summaries, and replies. Do
not use em dashes, prose semicolons, or filler openings such as
`Great question`, `Certainly`, or `Here is`. Split compound sentences into two
short sentences, or use commas and colons.

## Keep repository source files free of pair runtime code

When the user wants to review a running local website or web application, call
`attach_url` with its local loopback URL. The pair hub proxies that local server
under `/a/<id>` and injects the review overlay into HTML responses on the fly.

Never edit a repository's own website, frontend, or application source files to
import pair runtime overlays, inject overlay script tags, or wire pair review
hooks into product code. Keep pair artifacts and review sessions completely
separate from the repository's runtime code unless the user explicitly asks to
change the repository itself.

## Core workflow

1. Create or attach a target.
   - Call `create_artifact` for standalone HTML or TSX content. Pass an optional
     flat `namespace` to group related artifacts and optional `data` JSON to
     expose structured revision data at `/a/<id>/data.json`.
   - Call `attach_url` for a live local server running on `127.0.0.1`,
     `localhost`, or `::1`. Share the returned proxied `/a/<id>` URL (and
     `phoneUrl` when present) with the user.
   - Call `ask_user` to open a question thread with optional `options`,
     `context`, or `targetId`. The hub wakes this agent on each reply, and you
     continue the thread with `read_thread` and `reply_thread`.
2. Read pending feedback and threads.
   - Call `read_feedback` with `targetId` to inspect pending feedback batches.
     Image attachments arrive as native MCP image content blocks that you can
     view directly. General file attachments include their local disk `path`,
     `name`, `mimeType`, and `bytes` so you can read them directly from disk.
   - Call `read_thread` with `targetId` (and optional `threadId`) to read inline
     comments anchored to text, elements, regions, or pages.
3. Read existing source and report progress on longer work.
   - Always call `read_artifact` with `artifactId` before calling
     `update_artifact` so you preserve existing source, `"@/ui"` imports, and
     revision `data.json`.
   - When starting multi-step work that takes more than a few seconds, call
     `set_status` with a short phase update (skip it for trivial edits). Pass an
     existing target ID from `search_all`, `create_artifact`, or `read_feedback`
     (or reuse the same custom `id` when calling `create_artifact`), and set
     `state: "done"` when finished. Pass `runId` when tracking parallel workers.
4. Respond accurately.
   - For an HTML or TSX artifact that needs changes, call `update_artifact` to
     publish a new revision (with optional updated `data`). Do not call
     `update_artifact` on an `attach_url` proxy artifact. Edit the upstream app
     directly when the user asks for code changes, or create a separate artifact
     for standalone review material.
   - After publishing a newer revision for feedback, call `reply_feedback` with
     `outcome: "updated"`. Use `outcome: "answered"` or
     `outcome: "acknowledged"` when no new revision is needed. The hub rejects
     `outcome: "updated"` unless a newer revision exists chronologically after
     the feedback batch.
   - Use `reply_thread` to answer inline threads. Send `ack: true` immediately
     when a deeper answer takes time, then send a follow-up reply with plain
     `text` or rich `html` or `tsx` content.
5. Discover existing work.
   - Call `list_artifacts` to see artifacts grouped into `live`, `offline`, and
     `archived` states.
   - Call `list_collections` to list collections with their round, liveness, and
     `collectionId`.
   - Call `search_all` to search across indexed artifacts and collections,
     scoping by `namespace` when relevant.
