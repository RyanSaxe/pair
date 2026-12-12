# @ryansaxe/pair-server

Local HTTP and SSE hub for pair 1.0 artifacts, reverse-proxied local web apps,
feedback batches, threads, live status, uploads, and search.

## Capabilities

- Stores artifacts, revisions, `data.json`, uploads, feedback, threads, and
  status sidecars on disk under `$PAIR_STATE_DIR`.
- Maintains a rebuildable `node:sqlite` FTS5 index (`index.sqlite`).
- Compiles TSX artifacts at publish time with `esbuild`, rejecting bare `"pair"`
  imports and unbound `@/ui` JSX tags with HTTP 400.
- Proxies loopback servers (`127.0.0.1`, `localhost`, `::1`) under `/a/<id>`
  with the `@ryansaxe/pair-overlay` boot script injected into HTML responses.
- Hosts plugins through `PairPlugin`, `NotificationProvider`, and
  `SearchAdapter`.
