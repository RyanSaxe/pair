# Working on pair

[README.md](README.md) covers installing and running pair. This file covers the
vision, boundaries, and engineering bar for changing it.

## Product vision

`pair-mcp` is an open, general-purpose local substrate for rich interactive
artifacts, multi-page collections, threaded review, and agent wake routing.
Anyone can build a completely different tool on top of it, such as a code
reviewer, a design study, a dashboard, living documentation, or an interactive
prototype.

`pair` is one opinionated collaborative planning and alignment workflow layered
on top of `pair-mcp` through generic plugin hooks.

Every architectural choice should make `pair-mcp` stronger as an unopinionated
primitive while keeping `pair` calm, fast, visual, and trustworthy on desktop
and phone.

## Principles and boundaries

- **Conceptual decoupling of `pair` from `pair-mcp`:** Import-ban lint rules
  catch code imports, not leaky abstractions. Never embed session, round,
  Agreed, proposal, or terminal-manager concepts into core schemas, MCP tool
  descriptions, component references, or overlay chrome. Expose generic
  extension hooks in core and keep workflow opinions in `pair`.
- **Overlay-only Shadow DOM without host mutation:** Render every overlay
  indicator and control inside the floating Shadow DOM host, and never inject
  banners, sticky bars, or layout-mutating wrappers into arbitrary HTML or
  proxied local pages. Let host page clicks run first and ignore no-op DOM
  mutations when checking whether the page reacted.
- **Delete dead paths instead of keeping parallel strata:** Remove obsolete
  code, compatibility shims, and stale docs when replacing behavior. Parallel
  paths create context rot that causes future agents to reintroduce retired
  patterns.
- **Operational safety:** Never run a development hub on port `4747` or against
  `~/.local/state/pair`, which belong to live sessions on this machine. Build
  first with `npm run build`, then isolate every scratch hub and CLI run to
  temporary state and config directories on a free port in `4880` to `4899` with
  `PAIR_WAKE=off`:

```sh
state=$(mktemp -d)
config=$(mktemp -d)
env PAIR_STATE_DIR=$state PAIR_CONFIG_DIR=$config PAIR_HUB_PORT=4888 PAIR_HUB_HOST=127.0.0.1 PAIR_WAKE=off node packages/pair/dist/cli.js mcp
```

Leave `PAIR_WAKE` unset only when testing wake delivery itself, and pass
`PAIR_HOST` (such as a LAN or Tailscale IP) only when testing phone access.
Always use Chrome for Testing or Playwright WebKit for tests and verification
scripts on macOS, never system Google Chrome (which accumulates keychain entries
and stalls `secd`).

## Engineering, testing, and design expectations

- **Explicit single-owner state machines:** Avoid implicit state machines built
  from tangled `useState`, `useRef`, and `useEffect` chains. Model stateful
  subsystems as single-owner stores and pure reducers, and bridge external
  browser or network subscriptions with `useSyncExternalStore` (enforced by
  project React lint rules in `.byor/rules/project/`).
- **What counts as a good test:** Protect observable behavior at the strongest
  owning boundary (HTTP, MCP, CLI, and real Chromium or WebKit). Do not write
  tests that codify internal CSS classes, private helper math, markup regexes,
  or test-only exports. Delete brittle tests that block clean refactoring.
- **Calm, cohesive interface craft:**
  - Never stack decorative `Badge` strips above page headings, and never leak
    raw internal strings such as `iterate` into user-facing chrome.
  - Float every menu, popover, emoji picker, or dropdown over the layout clamped
    inside the viewport, with zero layout shift.
  - Keep every dock button in a fixed slot with a steady icon across sidebar
    toggles, page switches, and revision views.
  - Put primary actions directly in the header or bar where they belong, never
    behind a junk-drawer overflow menu.
  - Keep emoji reactions quiet (no agent wake, thread open, reply box editable)
    and separate from explicit thread resolution.
  - Give reading panes, thread messages, and code diffs full available width,
    with desktop edge and corner resizing that saves per-surface sizes and
    resets on double-click (disabled on coarse pointers and narrow viewports).
  - Keep Spotlight keyboard flow in Search and Inbox: keep focus on the search
    input when clicking tabs or filters, navigate rows with `ArrowDown`,
    `ArrowUp`, `Ctrl+J`, and `Ctrl+K`, enter the reading pane with `Tab` or
    `Ctrl+L`, step back with `Escape`, `Shift+Tab`, or `Ctrl+H`, and never
    reorder a row out from under the cursor when it transitions from unread to
    read.
- **Geometry-driven layout and multi-geometry verification:** Drive modal
  fitting, keyboard avoidance, scroll bounds, and drag or resize behavior from
  one shared `visualViewport` source of truth, never from scattered per-screen
  width breakpoints or conflicting pointer gates. Keep every touch input at or
  above `16px`. Verify every UI change across real Playwright geometries
  covering desktop (`1280x800`), portrait phone (`390x844` touch), landscape
  short touch (`844x390` with active keyboard), unfolded foldable (`820x840`
  coarse pointer), compact foldable (`820x600`), and tablet (`1024x768` coarse
  pointer with active keyboard), checking visibility inside `visualViewport`,
  zero horizontal overflow, stable dock slots, and working focus and input
  flows.
- **Smooth, motion-safe transitions:** Animate every disclosure, drawer, modal,
  tab, card, or list transition that shifts surrounding layout with a short
  ease-out curve (180 to 220ms). Cancel in-flight animations cleanly on rapid
  re-toggle, and disable motion under `prefers-reduced-motion: reduce`.
- **Real proof over prose or fake stubs:** Show real rendered screenshots or
  working prototypes for visual and interaction choices, and exercise real UI
  flows before calling work done.
- **Anti-sprawl guardrails:** Name tests after behavior rather than round or
  wave numbers, route all `.animate()` calls through the motion core modules,
  keep every package source file at or under 700 lines
  (`scripts/check-file-size.mjs`), and avoid unused internal exports
  (`scripts/check-unused-exports.mjs`).

## Single-owner architecture map

Each stateful subsystem has one canonical owner. BYOR `ast-grep` rules in
`.byor/rules/project/` reject duplicate listeners, clocks, motion calls, scroll
locks, and config readers outside these modules:

- **Overlay connection, wake, and config:**
  `packages/overlay/src/hub/hubConnection.ts` (`overlay.single-hub-connection`).
- **Overlay live clock and wake barrier:**
  `packages/overlay/src/state/liveClock.ts` (`overlay.single-live-clock`).
- **Overlay run status, Ping, and Retry:**
  `packages/overlay/src/state/runStatus.ts`.
- **Overlay surface stack, Escape, and scroll lock:**
  `packages/overlay/src/state/surfaceStack.ts` (`overlay.single-surface-stack`).
- **Overlay threads, seen state, and undo toasts:**
  `packages/overlay/src/state/threadStore.ts`, `threadActions.ts`,
  `seenStore.ts`, `undoStore.ts`, and
  `packages/overlay/src/components/ThreadConversation.tsx`.
- **Overlay motion and WAAPI core:**
  `packages/overlay/src/hooks/surfaceMotion.ts` and
  `packages/overlay/src/hooks/listMotion.ts` (`overlay.single-motion-owner`).
- **Server config and theme loader:** `packages/server/src/config.ts`
  (`server.single-config-reader`).
- **Server shared primitives for plugins:**
  `packages/server/src/compiler/js-scan.ts`, `document-shell.ts`,
  `compiler/tsx-export.ts`, `routes-assets.ts` (`createStaticAssetHandler`), and
  `target-state.ts` (`updateOverlaySidecar`).

## Checks, branches, and repository skills

Install dependencies and browsers once per checkout:

```sh
npm ci
npx playwright-core install chromium webkit
prek install
```

Run `npm run build` after changing package sources before browser tests or a
scratch hub. Run the full check suite before committing or opening a pull
request:

```sh
npm run build
npm test
npm run test:browser
npm run typecheck
npm run lint
prek run --all-files
ast-grep scan
```

Pull requests land on `develop`. Write commit messages in Conventional Commits
format (for example, `fix(overlay): keep mobile selection pill clear of dock`).

Read `.agents/skills/test-audit/SKILL.md` before writing, changing, or deleting
tests. Read `.agents/skills/writing/SKILL.md` before changing repository docs,
agent skills, or component references.
