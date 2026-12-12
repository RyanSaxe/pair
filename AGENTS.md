# Working on pair

pair 1.0 is a TypeScript monorepo built from six decoupled core packages and one
session-workflow package layered on top. [README.md](README.md) covers running
pair. This file covers changing it.

## Packages

Each workspace package lives under `packages/` with its unit tests in
`packages/<name>/tests/`. Integration and browser tests live under `tests/`.

- `packages/protocol` (`@ryansaxe/pair-protocol`): shared domain schemas
  (`Artifact`, `Collection`, `Round`, `Session`, `Thread`, `NotificationItem`,
  `SearchDocument`), plugin contracts, and theme tokens (Catppuccin default plus
  four presets).
- `packages/wake` (`@ryansaxe/pair-wake`): agent CLI wake adapters, pluggable
  `wake.provider` protocol v1 runner, session registration (`register`,
  `setup-codex`), and standalone multi-agent terminal commands (`spawn`,
  `agents`, `message`).
- `packages/overlay` (`@ryansaxe/pair-overlay`): Preact Shadow DOM annotation
  dock, dock-aware mobile selection pill, popovers, Bell inbox, Command Sheet,
  live status drawer, region screenshots, and drawing stage.
- `packages/ui` (`@ryansaxe/pair-ui`): opt-in React TSX component library
  exposed to compiled pages as `@/ui` (`Page`, `Section`, `Card`, `Callout`,
  `Decision`, `Checklist`, `CodeView`, `Diagram`, `Formula`, `Chart`, `Plot`,
  and bridge hooks).
- `packages/server` (`@ryansaxe/pair-server`): local HTTP/SSE hub on
  `127.0.0.1:4747`, rebuildable `node:sqlite` FTS5 search index, streamed binary
  uploads, loopback `attach_url` reverse proxy, TSX compiler, and plugin host
  (`PairPlugin`, `NotificationProvider`, `SearchAdapter`).
- `packages/mcp` (`@ryansaxe/pair-mcp`): standalone MCP stdio server
  (`pair-mcp`), `PairMcpExtension` hook, and bundled skill resources.
- `packages/pair` (`@ryansaxe/pair`): `pair 1.0` plugin, Quiet Left Rail shell,
  inline Prev/Next page strips, Rounds/Agreed/Work/Plan workflow, and `pair`
  CLI.

## Architecture rules

- **Strict core decoupling:** The six core packages (`@ryansaxe/pair-protocol`,
  `@ryansaxe/pair-wake`, `@ryansaxe/pair-overlay`, `@ryansaxe/pair-ui`,
  `@ryansaxe/pair-server`, `@ryansaxe/pair-mcp`) must never import
  `@ryansaxe/pair` or hardcode session, workflow, or external terminal-manager
  concepts. Layer host-specific behavior through generic extension hooks
  (`PairPlugin`, `NotificationProvider`, `SearchAdapter`, `PairMcpExtension`,
  `dockActions`, `suppressStatusPill`, `wake.provider`).
- **Overlay-only UI:** Every `@ryansaxe/pair-overlay` indicator and control
  lives inside the floating Shadow DOM host (`#__pair_overlay_host__`). Never
  inject host-page banners, sticky bars, or layout-mutating wrappers into
  arbitrary HTML or `attach_url` pages.
- **File size limit:** Keep every source and test file at or below 1,000 lines
  (`prek` `max-file-lines`).
- **Guide and skill text:** Text under `packages/pair/guide/`,
  `packages/pair/skills/`, and `packages/mcp/skills/` gives only actionable
  instructions for the agent. Omit frame display details and reviewer motives.
  Name other guide files by command (for example,
  ``run `pair guide build-review.md` ``), not by relative Markdown link.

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
  `packages/ui/dist/vendor/` via `scripts/build.mjs`. Run it after changing
  overlay or UI source files before running browser tests or opening a preview
  hub.
- `npm test` runs all unit and integration tests under `tests/*.test.ts` and
  `packages/*/tests/*.test.ts`.
- `npm run test:browser` runs `tests/browser/*.browser.ts` in Chrome for Testing
  and Playwright WebKit (375px iPhone).
- Always use Chrome for Testing or Playwright WebKit for tests and scratch
  verification scripts on macOS, never system Google Chrome (which accumulates
  keychain entries and stalls `secd`).

## Testing on a scratch hub

Never run a development hub on port `4747` or against `~/.local/state/pair`,
which belong to live sessions on this machine. Give every scratch hub and CLI
test its own temporary state and config directories, a free port in `4880` to
`4899`, and `PAIR_WAKE=off`:

```sh
state=$(mktemp -d)
config=$(mktemp -d)
env PAIR_STATE_DIR=$state PAIR_CONFIG_DIR=$config PAIR_HUB_PORT=4888 PAIR_HUB_HOST=127.0.0.1 PAIR_WAKE=off node packages/pair/src/cli.ts hub
```

Leave `PAIR_WAKE` unset only when testing wake delivery itself, and pass
`PAIR_HOST` (such as a LAN or Tailscale IP) only when verifying phone access.

## Branches and commits

Pull requests land on `develop`. Write commit messages in Conventional Commits
format (for example, `fix(overlay): keep mobile selection pill clear of dock`).

## Repository skills

- Read `.agents/skills/test-audit/SKILL.md` before writing, changing, or
  deleting tests.
- Read `.agents/skills/writing/SKILL.md` before changing `README.md`, `docs/`,
  `AGENTS.md`, `packages/pair/guide/`, `packages/pair/skills/`, or
  `packages/mcp/skills/`.
