# Standalone artifacts and MCP

`@ryansaxe/pair-mcp` lets any MCP-capable agent publish standalone HTML or React
TSX artifacts, group pages into collections, ask lightweight questions, and
proxy live local web applications without a session wrapper.

## Standalone HTML and TSX artifacts

- Call `create_artifact` with `kind: "html"` or `kind: "tsx"`, plus optional
  `namespace` and `data` JSON exposed at `/a/<id>/data.json`.
- Pass `collectionId` and `pageId` (plus optional `round` and `status`) on
  `create_artifact` or `update_artifact` to publish or revise a page inside a
  collection created with `create_collection`.
- Call `read_artifact` before `update_artifact` so revisions preserve existing
  source, imports, and `data.json`.
- Close pending feedback batches with `reply_feedback`, setting
  `outcome: "updated"` after publishing a newer revision, or `"answered"` or
  `"acknowledged"` when no revision is needed.

## Built-in Tailwind v4 styling and `@/ui` kit

The hub includes an offline pure-JS Tailwind v4 JIT compiler with no CDN
dependency and no native binaries. It compiles utility classes used in HTML
fragments, full HTML documents, and TSX artifacts. Semantic theme utilities such
as `bg-background`, `bg-card`, `text-foreground`, `border-border`, `bg-primary`,
and `dark:*` inherit the active pair theme preset. Full HTML documents keep zero
CSS reset (no Preflight) so existing page styles stay intact.

TSX artifacts can also import built-in components from `"@/ui"` (with
`className` and `style` passthrough on every component), including `Button`,
`Input`, `Textarea`, `Table`, `DataTable`, `Progress`, `Separator`, `Alert`, and
seven accessible Radix UI primitives (`Dialog`, `Popover`, `Tooltip`, `Select`,
`Accordion`, `Switch`, `Slider`, also available synchronously at
`"@/ui/radix"`). Charts (`Chart`), diagrams (`Diagram`), plots (`Plot`), math
formulas (`Formula`), code diffs (`CodeView`), and `lucide-react` icons are all
bundled offline. See [MCP tools and `@/ui` reference](../reference/mcp.md) for
the full list.

## Lightweight questions (`ask_user`)

When an agent only needs a quick answer rather than a full page, it calls
`ask_user`. The hub opens a lightweight question thread with zero page chrome,
optional quick-pick options, and inbox notification. When you reply, the hub
wakes the agent, which continues with `read_thread` and `reply_thread`.

## Reviewing live local apps (`attach_url`)

When you want to annotate a running local website or web application, the agent
calls `attach_url` with its loopback URL (`127.0.0.1`, `localhost`, or `::1`).
The hub reverse-proxies that server under `/a/<id>` and injects the
`@ryansaxe/pair-overlay` boot script into HTML responses on the fly. Your
repository's own application code never imports or bundles pair runtime files.

## Floating Shadow DOM overlay

Every artifact and proxied app mounts `@ryansaxe/pair-overlay` inside an open
Shadow DOM host (`#__pair_overlay_host__`):

- **Zero layout mutation:** The overlay never inserts sticky banners or wraps
  host DOM nodes.
- **Anchored feedback:** Highlight text, click a non-interactive block to leave
  a note, draw over a region screenshot, or add a general note. Page controls
  stay interactive by default because clicks go to the page first. To target a
  button, link, or other interactive control, use **Pick element**
  (<kbd>C</kbd>) or **Option+Click**. Active element outlines attach directly to
  the DOM element (`[data-pair-active-target]`) so highlights stay locked during
  scrolling.
- **Dock-aware mobile selection:** On touch viewports, highlighting text leaves
  the dock untouched and raises an equal-peer `Note | Ask | ×` pill in the
  dock-aware lane (above bottom docks, below top docks, or bottom-center when
  side-railed or folded) so native mobile selection callouts never cover it.

## Two-layer live agent status

1. **Automatic hub milestones (Layer 1):** The hub records `Woke agent` when
   feedback or a thread message is sent to a live target, `Read feedback` when
   the agent reads pending feedback (`pendingCount > 0`), and transitions to
   `done` when the agent updates or replies. Reading empty feedback never
   reopens a spinner.
2. **Opt-in `set_status` tool (Layer 2):** During multi-step work or parallel
   subagents, an agent calls `set_status` (optionally with `runId`) to post
   short phase updates. The overlay displays a calm minute-step status pill with
   a collapsible multi-agent timeline drawer.
