# MCP tools and `@/ui` reference

The `@ryansaxe/pair-mcp` server registers 16 generic MCP tools and one reference
resource over MCP stdio. No tool is specific to `@ryansaxe/pair`. Plugins attach
to generic collection and artifact calls by `providerId`.

## Core MCP tools

| Tool | Purpose |
| --- | --- |
| `create_artifact` | Create an HTML or TSX artifact on the hub and return its ID, URL, and optional `phoneUrl`. Accepts optional `collectionId`, `pageId`, `round`, and `status` to publish or update a page inside a collection. |
| `read_artifact` | Read an artifact's metadata, stored HTML or TSX source, and optional `data.json` before editing. |
| `update_artifact` | Append a new revision to an existing HTML or TSX artifact and sync its linked collection page when present. Rejects `attach_url` proxies. |
| `create_collection` | Create a multi-page collection container (defaults to `providerId: "collection"`). Delegates to a registered hub plugin when `providerId` matches a plugin (for example `providerId: "pair"`). |
| `update_collection` | Update a collection's title, round, pages, metadata, or archived state. Inherits the stored `providerId` and delegates to the matching hub plugin when present. |
| `attach_url` | Reverse-proxy a live local loopback server (`127.0.0.1`, `localhost`, or `::1`) under `/a/<id>` with the Shadow DOM overlay injected. |
| `list_artifacts` | List artifacts grouped into `live`, `offline`, and `archived` states, optionally filtered by `namespace`. |
| `list_collections` | List collections with their round, liveness, and URL, optionally filtered by `namespace`. |
| `ask_user` | Open a lightweight agent-started question thread with zero page chrome, optional quick-pick options, external context, or a `targetId`. |
| `read_feedback` | Read pending reviewer feedback batches. Returns image attachments as native MCP image blocks and other files with local disk paths. |
| `reply_feedback` | Close a feedback batch with `outcome` (`updated`, `answered`, or `acknowledged`) and optional `text` or `summary`. Requires a newer revision when `outcome` is `"updated"`. |
| `read_thread` | Read one thread or all review threads for a target artifact or collection. |
| `reply_thread` | Post an agent reply on a thread with `text`, `html`, `tsx`, or an immediate `ack: true`. |
| `set_status` | Post or clear a short live progress step for multi-step work or parallel runs (`runId`). |
| `search_all` | Search indexed artifacts, collections, and threads via SQLite FTS5, optionally scoped by `namespace`. |
| `get_component_reference` | Return the `@/ui` component list and the full component reference, or the props, examples, and craft rules of one entry when `component` is set. Names match in any case, and an unknown name returns an error that lists the valid names. |

## Asking the user with `ask_user`

`ask_user` creates an agent-started question thread with zero page chrome,
indexes it for search, broadcasts a live SSE update, records an inbox
notification, and returns without blocking. When the reviewer picks an option or
sends a reply, the hub wakes the agent holding the thread's lease. Continue the
conversation with `read_thread` and `reply_thread`.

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

## Reference resource

- `pair://references/components.md`: API reference for `@/ui` components, Radix
  primitives, bridge hooks, and theme tokens. `get_component_reference` returns
  the same text for an agent CLI that does not read MCP resources.

## Hub plugin delegation

Hub plugins do not add separate MCP tools. Instead, a plugin registers under a
`providerId` (such as `"pair"` for `@ryansaxe/pair`) and handles
`onCreateCollection`, `onUpdateCollection`, `onUpsertCollectionPage`, and
`afterTool`. When an agent calls `create_collection`, `update_collection`,
`create_artifact`, `update_artifact`, `read_feedback`, `reply_feedback`,
`read_thread`, or `reply_thread` on a target handled by that plugin, the hub
runs the plugin's `afterTool` hook and returns any inline `guidance` string in
the tool response.

## Built-in Tailwind v4 JIT styling

The hub compiles Tailwind v4 utility classes offline with a pure-JS JIT
compiler, with no CDN requests and no native binaries. It runs across HTML
fragments, full HTML documents, and TSX artifacts.

- **Semantic theme utilities:** `bg-background`, `bg-card`, `text-foreground`,
  `border-border`, `bg-primary`, and `dark:*` variants map directly to the
  active pair theme preset.
- **No Preflight on full HTML documents:** Full HTML documents keep zero CSS
  reset so existing styles render unchanged.

## Built-in `@/ui` and `@/ui/radix` component kit

TSX artifacts and session pages import components from `"@/ui"` (also aliased as
`"@pair-mcp/sdk"`). The hub compiles TSX with `esbuild` and resolves imports
offline from `packages/ui/dist/vendor/`. Every component accepts `className` and
`style` passthrough props.

- **Layout and surfaces:** `Page`, `Section`, `Card`, `Badge`, `Callout`,
  `Alert`, `Metric`, `MetricGrid`, `Tabs`, `Separator`, `Sources`, `Steps`.
- **Forms, actions, and data:** `Button` (variants `default`, `primary`,
  `secondary`, `outline`, `ghost`, `destructive`, and sizes `sm`, `md`, `lg`),
  `Input`, `Textarea`, `Table`, `DataTable`, `Progress`.
- **Accessible Radix UI primitives:** `Dialog`, `Popover`, `Tooltip`, `Select`,
  `Accordion`, `Switch`, `Slider`. Importing from `"@/ui"` loads them lazily,
  and importing from `"@/ui/radix"` loads them synchronously.
- **Review controls:** `Decision`, `Checklist`.
- **Bundled renderers and icons:** `CodeView` (Shiki syntax highlighting and
  unified or split diffs), `Formula` (Temml LaTeX-to-MathML), `Chart` (ECharts),
  `Diagram` (Pele for Mermaid), `Plot` (Observable Plot), and `lucide-react`
  icons.
- **Bridge hooks and helpers:** `useArtifactData`, `useFeedbackState`,
  `useInputMeta`, `usePageTheme`, `annotateElement`.

The compiler rejects bare `"pair"` imports, non-vendor `"@pair/*"` imports, and
unbound `@/ui` JSX tags at publish time so broken pages do not reach the
browser.
