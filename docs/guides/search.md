# Search and inbox

`pair` indexes every session page, Agreed summary, Work proposal, standalone
artifact, note, and thread in a local SQLite FTS5 index (`cache/index.sqlite`).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/search-dark.png">
  <img alt="The Command Workbench search modal querying retry across billing and infra namespaces, showing highlighted full-text snippets for threads, pages, Work, and Agreed." src="../assets/search-light.png">
</picture>

## Command Workbench (`⌘K` and `B`)

The floating dock has one unified Bell button (**Inbox & search · ⌘K**) that
opens the Split Command Workbench. There is no separate search button on the
dock. Selecting the Bell button opens **Inbox** when unread items exist, or
**Search** when Inbox is clear. You can also press <kbd>⌘K</kbd> (or
<kbd>Ctrl+K</kbd>) or <kbd>/</kbd> to search, or press <kbd>B</kbd> to open
**Inbox** directly.

- Switch views with the **Inbox**, **Waiting on agent**, **Hubs**, and
  **Search** tabs in the header.
- Type a full-text query or filter by namespace inline with `in:<namespace>`
  (such as `in:billing` or `in:infra`) using the autocomplete menu.
- Narrow results with the **Scope** and **Kinds** filter dropdowns (**Status**
  and **Type** in **Hubs**). **Scope** switches between all scopes, the current
  page or session, and known namespaces. **Kinds** filters by item type.
- Items group under **Needs retry**, **Unread**, **Pinned**, **This page**, and
  **Elsewhere** (**Live**, **Offline**, **Scratch**, and **Archived** in
  **Hubs**).
- Use the arrow keys and <kbd>Enter</kbd> to move through results and read
  threads, reply inline, or answer `ask_user` questions in the detail pane.
- Pin frequently referenced pages or threads so they stay under **Pinned**.

## Unread badges and quick cycling (`U`)

- Unread count badges appear on the Bell button shoulder and inside the folded
  dock circle (outgoing draft feedback counts appear separately on **Send**).
- Press <kbd>U</kbd> and <kbd>Shift+U</kbd> to cycle through unread
  notifications and replies without opening the workbench.
