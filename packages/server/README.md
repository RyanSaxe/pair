# @ryansaxe/pair-server

Local HTTP and SSE hub for pair 1.0 artifacts, collections, reverse-proxied
local web apps, feedback batches, threads, live status, uploads, and search.

## Capabilities

- Stores artifacts, collections, revisions, `data.json`, uploads, feedback,
  threads, and status sidecars on disk under `$PAIR_STATE_DIR`.
- Maintains a rebuildable `node:sqlite` FTS5 index (`index.sqlite`).
- Compiles TSX artifacts at publish time with `esbuild` and generates Tailwind
  v4 utility CSS offline in pure JavaScript for HTML fragments, full HTML
  documents, and TSX artifacts with zero CDN requests. Rejects bare `"pair"`
  imports and unbound `@/ui` JSX tags with HTTP 400.
- Proxies loopback servers (`127.0.0.1`, `localhost`, `::1`) under `/a/<id>`
  with the `@ryansaxe/pair-overlay` boot script injected into HTML responses.
- Loads hub plugins configured in `settings.json` with fail-fast startup
  validation and publishes a version and plugin fingerprint on `/health` so
  clients detect stale hubs.
- Hosts plugins through `PairPlugin`, `NotificationProvider`, `SearchAdapter`,
  collection lifecycle hooks (`onCreateCollection`, `onUpdateCollection`,
  `onUpsertCollectionPage`), submission hooks (`validateSubmission`,
  `onFeedbackSubmitted`), and scoped `afterTool` guidance hooks.
