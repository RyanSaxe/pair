# Working on pair

pair 1.0 is a TypeScript monorepo built from six decoupled core packages and one
session-workflow package layered on top. [README.md](README.md) covers running
pair. This file covers changing it.

## Packages

Each workspace package lives under `packages/` with its unit tests in
`packages/<name>/tests/`. Integration and browser tests live under `tests/`.

- `packages/protocol` (`@ryansaxe/pair-protocol`): shared domain and overlay
  schemas (`Artifact`, `Revision`, `Collection`, `CollectionPage`, `Thread`,
  `FeedbackBatch`, `NotificationItem`, `SearchDocument`), explicit thread state
  transitions (`thread-state.ts`), plugin contracts, and theme tokens
  (Catppuccin default plus four presets in `themes.ts`).
- `packages/wake` (`@ryansaxe/pair-wake`): agent CLI wake adapters, pluggable
  `wake.provider` protocol v1 runner, session registration (`register`,
  `setup-codex`), and standalone multi-agent terminal commands (`spawn`,
  `agents`, `message`).
- `packages/overlay` (`@ryansaxe/pair-overlay`): Preact Shadow DOM annotation
  dock (`dockModel`), unified Top-Edge Console (`consoleModel`) with expandable
  run list and ceiling retraction, dock-aware mobile selection pill, unified
  surface drag/resize (`useSurfaceInteraction`), popovers, Bell inbox, Command
  Sheet, region screenshots, and drawing stage.
- `packages/ui` (`@ryansaxe/pair-ui`): opt-in React TSX component library
  exposed to compiled pages as `@/ui` (`Page`, `Section`, `Card`, `Callout`,
  `Button`, `Input`, `Textarea`, `Table`, `DataTable`, `Progress`, `Separator`,
  `Alert`, `Decision`, `Checklist`, `CodeView`, `Diagram`, `Formula`, `Chart`,
  `Plot`, lazy Radix wrappers, and bridge hooks) and `@/ui/radix`
  (`packages/ui/src/radix.ts` for synchronous Radix UI primitives).
- `packages/server` (`@ryansaxe/pair-server`): local HTTP/SSE hub on
  `127.0.0.1:4747`, durable `PairStore` and `target-state.ts` persistence with
  lazy read migration (`storage-migrate.ts`), rebuildable `node:sqlite` FTS5
  search index, streamed binary uploads, loopback `attach_url` reverse proxy,
  single-pass TSX analyzer (`tsx-analyze.ts`), offline pure-JS Tailwind v4 JIT
  compiler (`packages/server/src/compiler/tailwind.ts`), and plugin host
  (`PairPlugin`, `NotificationProvider`, `SearchAdapter`).
- `packages/mcp` (`@ryansaxe/pair-mcp`): standalone MCP stdio server
  (`pair-mcp`) with declarative `TOOL_REGISTRY`, thin daemon RPC proxy, plugin
  CLI (`pair-mcp plugin`), and bundled component reference resource
  (`packages/mcp/references/components.md`).
- `packages/pair` (`@ryansaxe/pair`): `pair 1.0` hub plugin
  (`providerId: "pair"`), Quiet Left Rail shell with esbuild-bundled TypeScript
  client and `@layer components` CSS, explicit round/phase state machine
  (`round-state.ts`) persisted in `collections/<id>/plugin-pair.json`, inline
  Prev/Next page strips, bundled `pair-mcp` wrapper bin, `/pair` skill
  (`skills/pair/` and `packages/pair/skills/pair/`), and six OS-level `pair` CLI
  commands (`register`, `agents`, `message`, `spawn`, `setup`, `setup-codex`).

## Architecture rules

- **Strict core decoupling:** The six core packages (`@ryansaxe/pair-protocol`,
  `@ryansaxe/pair-wake`, `@ryansaxe/pair-overlay`, `@ryansaxe/pair-ui`,
  `@ryansaxe/pair-server`, `@ryansaxe/pair-mcp`) must never import
  `@ryansaxe/pair` or hardcode session, workflow, or external terminal-manager
  concepts. Layer host-specific behavior through generic extension hooks
  (`PairPlugin`, `NotificationProvider`, `SearchAdapter`, `dockActions`,
  `suppressStatusPill`, `wake.provider`).
- **Overlay-only UI:** Every `@ryansaxe/pair-overlay` indicator and control
  lives inside the floating Shadow DOM host (`#__pair_overlay_host__`). Never
  inject host-page banners, sticky bars, or layout-mutating wrappers into
  arbitrary HTML or `attach_url` pages.
- **File size limit:** Keep every source and test file at or below 1,000 lines
  (`prek` `max-file-lines`).
- **Skill and reference text:** Text in `skills/pair/`,
  `packages/pair/skills/pair/`, and `packages/mcp/references/components.md`
  gives only actionable instructions and accurate API facts for the agent. Omit
  frame display details and reviewer motives. Name MCP resources by URI (for
  example, `pair://references/components.md`) or by tool name
  (`get_component_reference`), not by relative Markdown link.

## UI and UX invariants

Every change to `packages/overlay`, `packages/ui`, or `packages/pair` keeps
these interaction rules:

- **Zero layout shift from popovers and pickers:** Opening a menu, popover,
  emoji picker, or dropdown floats it over the layout (with fixed or anchored
  positioning clamped inside the viewport). Never insert a picker or panel
  in-flow where it pushes surrounding text, buttons, or triggers out of place.
- **Stable dock muscle memory:** Keep every dock button in a fixed slot with a
  steady icon. Never add, remove, or morph dock buttons when toggling a sidebar,
  switching pages, or viewing an older revision. Host plugins that render their
  own navigation suppress the overlay's built-in navigation control through a
  generic `OverlayConfig` flag (`hostOwnsNavigation: true`) and supply one fixed
  `dockActions` button instead.
- **No junk-drawer overflow menus:** Put primary actions directly in the header
  or bar where they belong (such as `Pin`, `Open`, `Resolve`, and `Delete` with
  Undo). Do not hide unrelated or artifact-level actions behind a `···` menu on
  a message or item pane.
- **Keep reactions and thread state separate:** Reacting to a message with an
  emoji stays quiet (no agent wake), leaves the thread open and the reply box
  editable, and passes through in the review payload on Send. Resolving a thread
  is an explicit, separate action for clearing pins and Inbox clutter.
- **Full-width reading panes and resizable surfaces:** Do not cap reading panes,
  thread messages, or code diffs with narrow left-aligned `max-width` wrappers
  that leave dead space on the right. Keep desktop overlay panels edge- and
  corner-resizable with saved per-surface sizes and double-click reset, disabled
  on coarse pointers and viewports at or below `640px`.
- **Spotlight keyboard flow and sticky list order:** In Search and Inbox, keep
  the search input as focus home base when clicking tabs or filters, navigate
  rows with `ArrowDown`/`ArrowUp` and `Ctrl+J`/`Ctrl+K`, move into the reading
  pane with `Tab`/`Ctrl+L`, step back with `Escape`/`Shift+Tab`/`Ctrl+H`, and
  never teleport a row out from under the cursor when it transitions from unread
  to read.
- **Page-goes-first and touch ergonomics:** Let host page clicks run first and
  ignore no-op DOM mutations (`attributeOldValue: true`) when detecting whether
  the page reacted. Keep every touch input at or above `16px` (`prek`
  `no-ios-input-zoom`).
- **Geometry-driven layout, zero device or width band-aids:** Never fix layout,
  keyboard, scroll, touch, dock, or Safari/iOS bugs by scattering per-component
  width breakpoints, conflicting `pointer: coarse` vs. `max-width` gates, or
  duplicated `visualViewport` listeners. Drive modal fitting, keyboard
  avoidance, scroll bounds, and drag/resize from one shared `visualViewport`
  source of truth and shared surface primitives so every geometry (desktop,
  portrait phone, landscape phone, foldables such as Surface Duo, and tablets
  such as iPad) works from the same rules.
- **Multi-geometry verification before done:** Never verify UI, overlay, or
  shell changes only on `1280x800` desktop and `390x844` portrait phone. Every
  UI change must be verified across real Playwright geometries covering desktop
  (`1280x800`), portrait phone (`390x844` touch), landscape short touch
  (`844x390` with active keyboard), and wide touch / tablet / foldable
  (`820x600` and `1024x768` coarse pointer with active keyboard), checking
  visibility inside `visualViewport`, zero overflow, stable dock slots, and
  working focus/input flows.
- **Smooth, motion-safe layout transitions:** Animate any disclosure, drawer,
  modal, version list, or expandable card that shifts surrounding layout so the
  page never snaps abruptly on open or close. Keep animations short (around
  180-220ms with an ease-out curve), handle rapid re-toggles by cancelling
  in-flight animations cleanly, and disable motion under
  `prefers-reduced-motion: reduce`.
- **Anti-slop page craft:** Never stack decorative `<Badge>` pill strips above
  page headings, never present UI or UX choices as walls of prose or fake stubs
  (show real screenshots or clickable prototypes instead), and never leak raw
  internal strings such as `iterate` into user-facing chrome.

## Checks

Install dependencies and browsers once per checkout:

```sh
npm ci
npx playwright-core install chromium webkit
prek install
```

Run the full check suite before committing or opening a pull request:

```sh
npm run build
npm test
npm run test:browser
npm run typecheck
npm run lint
prek run --all-files
```

- `npm run build` bundles `packages/overlay/dist/` and
  `packages/ui/dist/vendor/` via `scripts/build.mjs` and compiles workspace
  packages into `packages/*/dist/` via `scripts/compile-packages.mjs`. Run it
  after changing package sources before running browser tests or opening a
  scratch hub.
- `npm test` runs all unit and integration tests under `tests/*.test.ts` and
  `packages/*/tests/*.test.ts`.
- `npm run test:browser` runs `tests/browser/*.browser.ts` in Chrome for Testing
  and Playwright WebKit (375px iPhone).
- Always use Chrome for Testing or Playwright WebKit for tests and scratch
  verification scripts on macOS, never system Google Chrome (which accumulates
  keychain entries and stalls `secd`).

## Testing on a scratch hub

Never run a development hub on port `4747` or against `~/.local/state/pair`,
which belong to live sessions on this machine. Build first with `npm run build`,
then give every scratch hub and CLI test its own temporary state and config
directories, a free port in `4880` to `4899`, and `PAIR_WAKE=off`:

```sh
state=$(mktemp -d)
config=$(mktemp -d)
env PAIR_STATE_DIR=$state PAIR_CONFIG_DIR=$config PAIR_HUB_PORT=4888 PAIR_HUB_HOST=127.0.0.1 PAIR_WAKE=off node packages/pair/dist/mcp-cli.js
```

Leave `PAIR_WAKE` unset only when testing wake delivery itself, and pass
`PAIR_HOST` (such as a LAN or Tailscale IP) only when verifying phone access.

## Branches and commits

Pull requests land on `develop`. Write commit messages in Conventional Commits
format (for example, `fix(overlay): keep mobile selection pill clear of dock`).

## Repository skills

- Read `.agents/skills/test-audit/SKILL.md` before writing, changing, or
  deleting tests.
- Read `.agents/skills/writing/SKILL.md` before changing `README.md`,
  `packages/*/README.md`, `docs/`, `AGENTS.md`, `skills/pair/`,
  `packages/pair/skills/`, or `packages/mcp/references/`.
