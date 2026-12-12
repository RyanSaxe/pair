# Standalone artifacts and MCP

`@ryansaxe/pair-mcp` lets any MCP-capable agent publish standalone interactive
HTML or React TSX artifacts and proxy live local web applications without a
multi-round session wrapper.

## Standalone HTML and TSX artifacts

- Call `create_artifact` with `kind: "html"` or `kind: "tsx"` (plus optional
  `namespace` and `data` JSON exposed at `/a/<id>/data.json`).
- TSX artifacts can import opt-in components from `"@/ui"` (compiled by the hub
  with `esbuild` and backed by bundled offline ESM vendor files, with zero CDN
  dependency at render time).
- Always call `read_artifact` before `update_artifact` so revisions preserve
  existing source, imports, and `data.json`.
- Close pending feedback batches with `reply_feedback`, setting
  `outcome: "updated"` after publishing a newer revision, or `answered` /
  `acknowledged` when no revision is needed.

## Reviewing live local apps (`attach_url`)

When you want to annotate a running local website or web application, the agent
calls `attach_url` with its loopback URL (`127.0.0.1`, `localhost`, or `::1`).
The hub reverse-proxies that server under `/a/<id>` and injects the
`@ryansaxe/pair-overlay` boot script into HTML responses on the fly. Your
repository's own application code never imports or bundles pair runtime files.

## Floating Shadow DOM overlay

Every artifact and proxied app mounts `@ryansaxe/pair-overlay` inside a closed
Shadow DOM host (`#__pair_overlay_host__`):

- **Zero layout mutation:** The overlay never inserts sticky banners or wraps
  host DOM nodes.
- **Anchored feedback:** Highlight text, click any element, draw over a region
  screenshot, or add a general note. Active element outlines attach directly to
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
