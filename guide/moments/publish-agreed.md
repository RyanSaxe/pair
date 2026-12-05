Now write the round's pages.

- Whenever you begin work on a page, or hand a page to a subagent or a spawned
  agent, run `pair progress --session-dir PATH --page ID --note "…"` yourself
  right away (at most 160 characters), and again at least every five minutes
  until you publish it. Leave pages whose work has not begun unstarted.
- When you publish a page and other pages are left, pass `--start ID` for each
  page whose work starts next, repeating `--start ID` when several pages start
  in parallel.
- Hand a page to a subagent or a spawned agent when its research or writing
  would hold up the other pages. Run `pair progress --page ID --note "…"`
  yourself when you start it, and also give it the session directory, the page's
  ID and `pair progress --session-dir PATH --page ID --note "…"` so it posts
  updates as it works. Also name `pair guide writing.md` in its brief, with each
  writing skill and instruction you follow.
- Publish each page as soon as it builds and you have checked it against
  `pair guide writing.md`. Check a subagent's page the same way, and check its
  facts too.
- Choose each component from the list below by what the reviewer needs to see.
  Before the session's first page, run `pair guide writing.md` and
  `pair guide components.md`.
- In a code block, a diagram's Mermaid text and before-after JSON pasted into
  the component's textarea, write `&lt;` for each `<` and `&amp;` for each `&`.
  `pair build` refuses a code block or a diagram with a `<` before a letter,
  `/`, `!` or `?`, and does not catch a missed `&`.
