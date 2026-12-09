# Working on pair 1.0 (v1 monorepo)

`v1` is a clean-slate TypeScript monorepo rewrite of `pair` built on decoupled,
independently installable packages. Legacy `0.6` code remains untouched on
`main` and `develop` and is not reused here.

## Packages

- `packages/protocol` (`@pair/protocol`): shared domain types (`Artifact`,
  `Collection`, `Round`, `Session`, `Thread`, `NotificationItem`,
  `SearchDocument`), schemas, and Catppuccin default theme tokens.
- `packages/wake` (`@pair/wake`): agent CLI wake adapters, session registration
  hooks (`register`, `setup-codex`), and standalone multi-agent terminal tools
  (`spawn`, `agents`, `message`).
- `packages/overlay` (`@pair/overlay`): floating Shadow DOM annotation dock,
  single Bell inbox, Command Sheet, universal region screenshots, and drawing
  stage.
- `packages/ui` (`@pair/ui`): opt-in React TSX component library (`Page`,
  `CodeView`, `Diagram`, `Formula`, `Chart`, `Plot`, `Decision`, `Checklist`).
- `packages/server` (`@pair/server`): local HTTP/SSE hub, rebuildable
  `node:sqlite` + FTS5 cache, streamed binary uploads, loopback proxy, and
  plugin registries (`NotificationProvider`, `SearchAdapter`, `PairPlugin`).
- `packages/mcp` (`@pair/mcp`): standalone MCP stdio server and SEP-2640 skills
  for arbitrary HTML/TSX artifacts and `attach_url` live apps.
- `packages/pair` (`@ryansaxe/pair`): `pair 1.0` plugin, Quiet Left Rail shell,
  Rounds/Agreed/Work/Plan workflow, and CLI entrypoint.

## Overlay-only UI rule

Every `@pair/overlay` indicator and control lives inside the floating Shadow DOM
overlay. Never inject host-page banners, sticky bars, or layout-mutating
wrappers into arbitrary HTML or `attach_url` pages.

## Checks

```sh
npm test
```
