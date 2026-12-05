Run `pair progress --session-dir PATH --page ID --note "…"` (at most 160
characters) when you start a page or hand it to a subagent or a spawned agent,
and again at least every five minutes until you publish it. Leave pages you have
not begun unstarted.

- Give each subagent or spawned agent the session directory, its page ID and
  `pair progress --session-dir PATH --page ID --note "…"` so it posts updates as
  it works.
- Before you publish a page that a subagent or a spawned agent wrote, check its
  facts and read it against `pair guide writing.md`.
