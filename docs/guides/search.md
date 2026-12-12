# Search and inbox

`pair` indexes every session page, Agreed summary, Work proposal, standalone
artifact, note, and thread in a local SQLite FTS5 index (`index.sqlite`).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/search-dark.png">
  <img alt="The Command Sheet search modal querying retry across billing and infra namespaces, showing highlighted full-text snippets for threads, pages, Work, and Agreed." src="../assets/search-light.png">
</picture>

## Command Sheet (`⌘K`)

Press <kbd>⌘K</kbd> (or <kbd>Ctrl+K</kbd>) or select the search icon on the
floating dock to open the Command Sheet:

- Filter across **All**, **Updates**, **Threads**, **Notes**, and **Pages**, or
  narrow results to a flat **namespace** pill (such as `billing` or `infra`).
- Use the arrow keys and <kbd>Enter</kbd> to jump straight to any matching
  artifact, session page, or inline thread.
- Pin frequently referenced pages so they stay at the top of search results.

## Bell inbox (`B`)

Select the Bell icon on the floating dock (or press <kbd>B</kbd>) to review
unread notifications and agent thread replies:

- Unread count badges appear on the Bell icon shoulder and inside the folded
  dock circle (outgoing draft feedback counts appear separately on **Send**).
- Notifications split into **Here** (current session or artifact) and
  **Elsewhere** (other live targets on the same hub).
- Press <kbd>U</kbd> and <kbd>Shift+U</kbd> to cycle through unread
  notifications quickly.
