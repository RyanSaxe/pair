# MCP tools and `@/ui` reference

`@ryansaxe/pair-mcp` exposes 12 core tools and 2 skill resources over MCP stdio.

## Core MCP tools

| Tool | Purpose |
| --- | --- |
| `create_artifact` | Create an HTML or TSX artifact on the hub and return its ID, URL, and optional `phoneUrl` |
| `read_artifact` | Read an artifact's metadata, stored HTML or TSX source, and optional `data.json` before editing |
| `update_artifact` | Publish a new revision of an existing HTML or TSX artifact (rejected on `attach_url` proxies) |
| `attach_url` | Reverse-proxy a live local server (`127.0.0.1`, `localhost`, or `::1`) under `/a/<id>` with the overlay injected |
| `list_artifacts` | List artifacts grouped into `live`, `offline`, and `archived` states |
| `read_feedback` | Read pending reviewer feedback batches; returns uploaded PNGs as native MCP image blocks and files with local disk paths |
| `reply_feedback` | Close a feedback batch with `outcome` (`updated`, `answered`, or `acknowledged`) and a summary |
| `read_thread` | Read inline reviewer threads anchored to text, elements, regions, or pages |
| `reply_thread` | Answer a thread with `text`, `html`, `tsx`, or an immediate `ack: true` |
| `set_status` | Post a short live progress step for multi-step work or parallel workers (`runId`) |
| `search_all` | Search indexed artifacts and collections via SQLite FTS5, optionally scoped by `namespace` |
| `list_collections` | List collections with their round, liveness, and `collectionId` |

## Bundled skill resources

- `pair://skills/pair-mcp/SKILL.md`: workflow guidance for creating artifacts,
  proxying local servers, reading feedback, and replying.
- `pair://skills/pair-mcp/references/components.md`: exact props for `@/ui`
  components, hooks, and the 12 CSS theme tokens.

## Optional `@ryansaxe/pair` MCP extensions

When embedding `createPairMcpServer` programmatically with
`createPairMcpExtension`, two session-specific tools are also registered:

- `get_plan`: read the validated `PlanBundle` for a pair session.
- `list_pair_sessions`: list pair sessions with phase, round, and URL.

## Opt-in `@/ui` TSX components

TSX artifacts and session pages import built-in components from `"@/ui"`
(resolved offline from `packages/ui/dist/vendor/`):

- **Layout:** `Page`, `Section`, `Card`, `Badge`, `Button`, `Callout`, `Metric`,
  `MetricGrid`, `Tabs`, `Sources`, `Steps`
- **Review controls:** `Decision`, `Checklist`
- **Rich renderers:** `CodeView` (Shiki), `Formula` (Temml MathML), `Chart`
  (ECharts), `Diagram` (Pele), `Plot` (Observable Plot)
- **Bridge hooks and helpers:** `useArtifactData`, `useFeedbackState`,
  `useInputMeta`, `usePageTheme`, `annotateElement`

The compiler rejects bare `"pair"` imports, non-vendor `"@pair/*"` imports, and
unbound `@/ui` JSX tags at publish time so broken pages never reach the browser.
