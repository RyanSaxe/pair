---
name: pair
description: "Run an interactive pair 1.0 session in rounds of browser pages for planning, design review, or build review. Use when the user asks to pair on a task or review work in the browser."
---

# pair 1.0

1. Use the `pair` CLI for multi-round sessions. For standalone MCP artifacts,
   `attach_url`, `ask_user`, or `search_all`, use the `pair-mcp` skill directly
   without running `pair guide`.
2. Run `pair guide` and follow the instructions it prints.
3. When publishing Build-round review pages, run `pair guide build-review.md`
   for review and proof-of-work guidance.
4. When a command fails to reach the hub or wake an agent, run `pair check` or
   start the hub with `pair hub`.
