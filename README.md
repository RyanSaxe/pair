<h1>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img alt="pair" src="assets/logo-light.svg">
</picture>
</h1>

## Pair programming, now that your agent writes the code

In pair programming, one person drives and the other navigates. Agents write
most of the code now, so `pair` helps you navigate from your browser.

With `pair-mcp`, your agent publishes pages with diagrams, charts, diffs, and
choices, or opens your running local app for review without changing its code.
You review from your desktop or phone, leave notes and choices, and send your
feedback to your agent.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-mcp-dark.png">
  <img alt="A checkout retry review published by an agent on desktop and phone. The desktop view shows metrics, a flowchart, a latency chart, a tabbed code diff, a chosen backoff option, and a live status drawer. The phone view shows the same page with an open thread where the agent answered a question." src="assets/pair-mcp-light.png">
</picture>

## Get started

`pair-mcp` and `pair` need Node 22.23.5 or newer in 22, 24.22.3 or newer in 24,
or 26.13.1 or newer.

```sh
npm install -g @ryansaxe/pair-mcp         # the MCP server and local hub
npx skills add RyanSaxe/pair -g -s pair-mcp
```

Add `pair-mcp` to your agent's MCP configuration:

```json
{
  "mcpServers": {
    "pair": {
      "command": "pair-mcp"
    }
  }
}
```

Then ask your agent for a page:

- "show me how this service handles retries, with a diagram and latency chart"
- "compare two ways to cache these queries so I can pick one"
- "open `http://localhost:3000` in pair so I can mark up the checkout layout"

Your agent publishes the page and opens it in your browser.
[Install](docs/getting-started/install.md) also covers running from a local
checkout and startup hooks.

## The primitives

Highlight any word or line to leave a note, sketch over a layout or chart, or
pick between options. When you press **Send**, the local hub saves your feedback
and wakes your agent. Start a thread when you want an answer right away. Your
agent replies in place while it keeps working.

A status pill in the corner shows what your agent is doing and expands when
multiple tasks run at once. Press <kbd>⌘K</kbd> to answer questions your agent
is waiting on or search across every page and thread. One local hub serves
everything on your machine.

## The `pair` app

For larger tasks you want to plan before your agent edits your project, install
`@ryansaxe/pair`. It includes `pair-mcp` and adds structured rounds on top of
the same pages, notes, threads, and inbox.

```sh
npm install -g @ryansaxe/pair             # the pair app, with pair-mcp included
npx skills add RyanSaxe/pair -g           # the pair and pair-mcp skills
```

Invoke the `pair` skill with a task:

- "plan retrying a charge when the payment gateway times out"

Each round starts on **Agreed** with the decisions you have settled so far. Your
agent records suggested work as proposals on **Work**, and edits your project
only after you approve a proposal.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-dark.png">
  <img alt="A pair session in a browser. A sidebar lists Agreed, the pages of round 2, and Work. The open page explains a change to retry logic, with a note open on a selected phrase and a code diff below it." src="assets/pair-light.png">
</picture>

## Documentation

- [Install](docs/getting-started/install.md): npm packages, MCP config, local
  checkout, and startup hooks.
- [Standalone pages and MCP](docs/concepts/artifacts-and-mcp.md): HTML and TSX
  pages, live local app review, and agent status.
- [Sessions and rounds](docs/concepts/sessions-and-rounds.md): rounds, Agreed,
  plans, and Work proposals.
- [Search and inbox](docs/guides/search.md): answer agent questions and search
  across pages and threads.
- [Advanced setup](docs/guides/advanced-setup.md): themes, phone access, wake
  providers, and multi-agent messaging.
- [Upgrading from 0.6](docs/guides/migration.md): moving existing installs and
  sessions to v1.
- Reference: [MCP tools and components](docs/reference/mcp.md),
  [commands](docs/reference/commands.md), and
  [architecture](docs/concepts/architecture.md).
- [Troubleshooting](docs/troubleshooting.md): fixes for common issues.

To change `pair`, start at [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
