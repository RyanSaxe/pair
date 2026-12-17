<h1>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img alt="pair" src="assets/logo-light.svg">
</picture>
</h1>

## Pair programming, now that your agent writes the code

In pair programming, one person drives and the other navigates. Agents write
most of the code now, so `pair` helps you navigate from your browser.

With `@ryansaxe/pair-mcp`, your agent publishes interactive HTML or TSX pages
with diagrams, charts, diffs, and choices, or proxies your running local app for
review without changing its code. You review from your desktop or phone, leave
notes, pick between options, and send your feedback to your agent.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-mcp-dark.png">
  <img alt="A pair-mcp page titled TSX compiler & overlay pipeline on desktop and phone. The desktop view shows metric tiles, a pipeline flowchart, a vendor chunk size chart, a tabbed code diff, a chosen Tailwind v4 strategy option, and a live status drawer. The phone view shows the same page with an open thread where the agent answered a question about Shadow DOM CSS isolation." src="assets/pair-mcp-light.png">
</picture>

## Get started

`pair-mcp` and `pair` need Node 22.23.5 or newer in 22, 24.22.3 or newer in 24,
or 26.13.1 or newer.

`@ryansaxe/pair-mcp` runs as a standalone MCP server with no separate skill to
install. Add it to your agent client with one command:

Claude Code:

```sh
claude mcp add pair -- npx -y @ryansaxe/pair-mcp@latest
```

Codex:

```sh
codex mcp add pair -- npx -y @ryansaxe/pair-mcp@latest
```

Other MCP clients (Cursor, Claude Desktop, OpenCode, Antigravity, and others):

```json
{
  "mcpServers": {
    "pair": {
      "command": "npx",
      "args": ["-y", "@ryansaxe/pair-mcp@latest"]
    }
  }
}
```

Then ask your agent for a page:

- "show me how this service handles retries, with a diagram and latency chart"
- "compare two ways to cache these queries so I can pick one"
- "open `http://localhost:3000` in pair so I can mark up the checkout layout"

Your agent publishes the page and returns a local URL to open in your browser.
[Install](docs/getting-started/install.md) also covers global installs, hub
plugins, running from a local checkout, and startup hooks.

## In the browser

Highlight any word or line to leave a note, sketch over a layout or chart, or
pick between options. When you press **Send**, the local hub saves your feedback
and wakes your agent. Start a thread when you want an answer right away, or
answer questions your agent sends through `ask_user`. Your agent replies in
place while it keeps working.

The hub compiles TSX artifacts offline with built-in `@/ui` components, Radix
primitives, charts, diagrams, formulas, diffs, and a pure-JS Tailwind v4 JIT
compiler. A status pill in the corner shows what your agent is doing and expands
when multiple tasks run at once. Press <kbd>⌘K</kbd> to answer pending questions
or search across every page and thread. One local hub serves everything on your
machine.

## The `/pair` workflow

For larger tasks you want to plan before your agent edits your project, install
`@ryansaxe/pair`. It adds a hub plugin and a `/pair` skill that runs only when
you invoke it, built on the same `pair-mcp` tools, notes, threads, and inbox. If
you previously installed `@ryansaxe/pair-mcp` globally, remove it first with
`npm uninstall -g @ryansaxe/pair-mcp` so both packages do not collide on the
global `pair-mcp` binary.

```sh
npm install -g @ryansaxe/pair
npx skills add RyanSaxe/pair -g
```

Point your MCP client at the global `pair-mcp` command (for example,
`claude mcp add pair -- pair-mcp` or `"command": "pair-mcp"`), which preloads
the `pair` plugin automatically. To load a local or co-installed plugin into an
existing `pair-mcp` setup, run `pair-mcp plugin add <package-or-path>`.

Invoke `/pair` with a task:

- "/pair plan retrying a charge when the payment gateway times out"

Your agent drives every round through `pair-mcp` tools. Each round starts on
**Agreed** with the decisions you have settled so far. Your agent edits your
project once you approve the plan or start a follow-up proposal on **Work**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-dark.png">
  <img alt="A pair session in a browser. A sidebar lists Agreed, the pages of round 2, and Work. The open page explains a change to retry logic, with a note open on a selected phrase and a code diff below it." src="assets/pair-light.png">
</picture>

## Documentation

- [Install](docs/getting-started/install.md): MCP client commands,
  `@ryansaxe/pair`, hub plugins, local checkouts, and startup hooks.
- [Standalone artifacts and MCP](docs/concepts/artifacts-and-mcp.md): HTML and
  TSX artifacts, Tailwind v4 styling, `attach_url`, `ask_user`, and live status.
- [Sessions and rounds](docs/concepts/sessions-and-rounds.md): phases, Agreed,
  plans, Work proposals, and transition reminders.
- [Search and inbox](docs/guides/search.md): answer agent questions and search
  across pages and threads.
- [Advanced setup](docs/guides/advanced-setup.md): themes, phone access,
  plugins, custom moments, wake providers, and multi-agent messaging.
- [Upgrading from 0.6](docs/guides/migration.md): moving existing installs and
  sessions to v1.
- Reference: [MCP tools and components](docs/reference/mcp.md),
  [commands](docs/reference/commands.md), and
  [architecture](docs/concepts/architecture.md).
- [Troubleshooting](docs/troubleshooting.md): fixes for common issues.

To change `pair`, start at [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
