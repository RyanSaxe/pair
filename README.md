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

### Standalone `@ryansaxe/pair-mcp`

`@ryansaxe/pair-mcp` runs as a standalone MCP server with no separate skill to
install. Install it globally and run `pair-mcp setup` to configure wake hooks
and the `pair` MCP server across every installed agent CLI (Claude Code, Codex,
Antigravity, Copilot, OpenCode, and Pi):

```sh
npm install -g @ryansaxe/pair-mcp
pair-mcp setup
# or without a global install:
npx -y @ryansaxe/pair-mcp@latest setup
```

Prefer not to install globally? Add it directly with `npx`:

```sh
claude mcp add pair -- npx -y @ryansaxe/pair-mcp@latest
# or in Codex:
codex mcp add pair -- npx -y @ryansaxe/pair-mcp@latest
```

Then ask your agent for a page:

- "show me how this service handles retries, with a diagram and latency chart"
- "compare two ways to cache these queries so I can pick one"
- "open `http://localhost:3000` in pair so I can mark up the checkout layout"

Your agent publishes the page and returns a local URL to open in your browser.
[Install](docs/getting-started/install.md) also covers manual JSON configs,
running from a local checkout, and verifying setup with `--check`.

## In the browser

Highlight any word or line to leave a note, sketch over a layout or chart, or
pick between options. When you press **Send**, the local hub saves your feedback
and wakes your agent. Start a thread when you want an answer right away, or
answer questions your agent sends through `ask_user`. Your agent replies in
place while it keeps working.

The hub compiles TSX artifacts offline with built-in `@/ui` components, Radix
primitives, charts, diagrams, formulas, diffs, and a pure-JS Tailwind v4 JIT
compiler. A Top-Edge Console shows what your agent is doing and expands when
multiple tasks run at once. Press <kbd>⌘K</kbd> to answer pending questions or
search across every page and thread. One local hub serves everything on your
machine.

## The `/pair` workflow

For larger tasks you want to plan before your agent edits your project, install
`@ryansaxe/pair` and run `pair setup`. It registers the `@ryansaxe/pair` hub
plugin in `settings.json`, configures wake hooks and MCP client entries, and
copies the bundled `/pair` skill (which runs only when you invoke it) into your
detected agent CLIs. `@ryansaxe/pair-mcp` and `@ryansaxe/pair` can be installed
side by side globally with zero binary collisions.

```sh
npm install -g @ryansaxe/pair
pair setup
# or without a global install:
npx -y @ryansaxe/pair@latest setup
```

Invoke `/pair` with a task:

- "/pair plan retrying a charge when the payment gateway times out"

Your agent drives every round through `pair-mcp` tools. Each round starts on
**Agreed** with the decisions you have settled so far. Your agent edits your
project once you approve the plan or start a follow-up proposal on **Work**.

Need more setup or multi-agent tooling?

- **Multi-agent commands** (`pair spawn`, `pair message`, `pair agents`):
  [Multi-agent terminal messaging](docs/guides/advanced-setup.md#multi-agent-terminal-messaging)
  and [CLI reference](docs/reference/commands.md#pair-cli-ryansaxepair).
- **Custom wake providers** (`wake.provider` for tmux, Rex, or custom bridges):
  [Pluggable wake provider](docs/guides/advanced-setup.md#pluggable-wake-provider-wakeprovider).
- **Hub plugins** (`pair-mcp plugin add`, `list`, `remove` and version checks):
  [Hub plugins](docs/guides/advanced-setup.md#hub-plugins-settingsjson) and
  [Install](docs/getting-started/install.md#manage-hub-plugins).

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
