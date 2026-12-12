# MCP tools and `@/ui` reference

The `@ryansaxe/pair-mcp` server registers 13 core tools and 2 skill resources
over MCP stdio.

## Core MCP tools

| Tool | Purpose |
| --- | --- |
| `create_artifact` | Create an HTML or TSX artifact on the hub and return its ID, URL, and optional `phoneUrl`. |
| `read_artifact` | Read an artifact's metadata, stored HTML or TSX source, and optional `data.json` before editing. |
| `update_artifact` | Append a new revision to an existing HTML or TSX artifact. Rejects `attach_url` proxies. |
| `attach_url` | Reverse-proxy a live local loopback server (`127.0.0.1`, `localhost`, or `::1`) under `/a/<id>` with the overlay injected. |
| `list_artifacts` | List artifacts grouped into `live`, `offline`, and `archived` states, optionally filtered by `namespace`. |
| `read_feedback` | Read pending reviewer feedback batches. Returns image attachments as native MCP image blocks and other files with local disk paths. |
| `reply_feedback` | Close a feedback batch with `outcome` (`updated`, `answered`, or `acknowledged`) and optional `text` or `summary`. Requires a newer revision when `outcome` is `"updated"`. |
| `read_thread` | Read one thread or all review threads for a target artifact or collection. |
| `reply_thread` | Post an agent reply on a thread with `text`, `html`, `tsx`, or an immediate `ack: true`. |
| `ask_user` | Open an agent-started question thread with optional quick-pick options, external context, or a `targetId`. |
| `set_status` | Post or clear a short live progress step for multi-step work or parallel runs (`runId`). |
| `search_all` | Search indexed artifacts, collections, and threads via SQLite FTS5, optionally scoped by `namespace`. |
| `list_collections` | List collections with their round, liveness, and URL, optionally filtered by `namespace`. |

## Asking the user with `ask_user`

`ask_user` creates an agent-started question thread, indexes it for search,
broadcasts a live SSE update, records an inbox notification, and returns without
blocking. When the reviewer picks an option or sends a reply, the hub wakes the
agent holding the thread's lease. Continue the conversation with `read_thread`
and `reply_thread`.

### Parameters

| Parameter | Required | Description |
| --- | --- | --- |
| `question` | Yes | Prompt text shown to the reviewer. |
| `title` | No | Thread heading. Defaults to the first non-empty line of `question`, truncated to 60 characters. |
| `targetId` | No | Attach the thread to an existing artifact (`/a/<id>#thread=<threadId>`) or collection (`/s/<id>#thread=<threadId>`). When omitted, the hub creates a standalone `ask-<id>` target in the inbox (`/?inbox=1&thread=<threadId>`). |
| `context` | No | External origin used when `targetId` is omitted: `{ source, label, branch?, cwd?, href? }`. Defaults to `{ source: "agent", label: "Question" }`. |
| `namespace` | No | Search namespace override. Defaults to the target's namespace or a safe namespace derived from `context.source` (falling back to `"ask"`). |
| `options` | No | Quick-pick buttons shown alongside the reply box: array of `{ id, label, description? }`. |
| `html` | No | Optional HTML body attached to the opening agent message. |
| `tsx` | No | Optional TSX body attached to the opening agent message. |
| `openBrowser` | No | Defaults to `true`. Opens the thread URL in the default browser when no browser SSE client is connected and `PAIR_WAKE` is not `"off"`. |

### Return payload

| Field | Description |
| --- | --- |
| `threadId` | ID of the created thread. |
| `targetId` | Attached artifact or collection ID, or the generated `ask-<id>` target ID. |
| `url` | Local browser URL for the thread. |
| `phoneUrl` | Phone-reachable URL, included when configured. |
| `openedBrowser` | `true` if the server launched a browser window for this call, otherwise `false`. |

## Bundled skill resources

- `pair://skills/pair-mcp/SKILL.md`: workflow instructions for creating
  artifacts, proxying local servers, reading feedback, and replying.
- `pair://skills/pair-mcp/references/components.md`: exact props for `@/ui`
  components, hooks, and the 12 CSS theme tokens.

## Optional `@ryansaxe/pair` MCP extensions

When you embed `createPairMcpServer` programmatically with
`createPairMcpExtension`, the server registers two additional session tools:

- `get_plan`: validate that a Plan-phase session has no open decisions and
  return its `PlanBundle` and handoff prompt.
- `list_pair_sessions`: list pair sessions with phase, round, liveness, and
  browser URL.

## Opt-in `@/ui` TSX components

TSX artifacts and session pages import built-in components from `"@/ui"`, which
the compiler resolves offline from `packages/ui/dist/vendor/`:

- **Layout:** `Page`, `Section`, `Card`, `Badge`, `Button`, `Callout`, `Metric`,
  `MetricGrid`, `Tabs`, `Sources`, `Steps`
- **Review controls:** `Decision`, `Checklist`
- **Rich renderers:** `CodeView` (Shiki), `Formula` (Temml MathML), `Chart`
  (ECharts), `Diagram` (Pele), `Plot` (Observable Plot)
- **Bridge hooks and helpers:** `useArtifactData`, `useFeedbackState`,
  `useInputMeta`, `usePageTheme`, `annotateElement`

The compiler rejects bare `"pair"` imports, non-vendor `"@pair/*"` imports, and
unbound `@/ui` JSX tags at publish time so broken pages do not reach the
browser.
