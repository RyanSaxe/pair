This feedback begins a new round, and you decide what it covers.

- Open the file at the `path` of every `<pair_image>` and at the `preview` of
  every drawing's `<pair_answer>`. When a `<pair_image>` also has a `scene`,
  read that file too: it is the sketch as Excalidraw JSON, with the text of each
  box and the arrows between them. Read each thread listed below that is about a
  decision.
- Compare every note, and anything the reviewer said in the chat, with the
  alignments on Agreed. `occurrence="N"` on a note means the reviewer quoted the
  Nth appearance of that text in its block. A note with `proposal="ID"` is about
  that proposal. A note or thread with `page="work"` and no `proposal` is about
  the session's proposals as a whole.
- Update Agreed's task first, then its alignments, as `pair guide agreements.md`
  describes.
- `everything-else-looks-good="yes"` means the reviewer agrees with everything
  your pages said, except where a note says otherwise. A decision where they
  chose no option is still not settled, even one you recommended, and neither is
  a question they did not answer. Without that attribute, treat a recommendation
  they did not comment on as unsettled.
- When the reviewer asks you to decide, take the option you recommended unless a
  note names another, and say in the alignment's `source` that you chose it.
- Keep building each proposal listed under "Proposals you are still building in
  this session", whether or not the feedback mentions it. When you choose this
  round's pages, include one for each part of that work you will finish in this
  round. When the feedback changes the parts, add each new part with
  `--status-left` and cross off each part the work no longer needs with
  `--status-drop`.
- When a note asks you for a piece of work, record a proposal for it unless one
  already covers it. Before you build the work, mark that proposal started with
  `pair propose --session-dir PATH --id ID --start WHERE --quote "…"`, quoting
  the note, and add `--page ROUND/PAGE` with the note's round and page.
- When a proposal the reviewer has not approved no longer applies, withdraw it
  with `pair propose --session-dir PATH --id ID --withdraw --reason "…"`. When
  its work was finished some other way, run the same command with
  `--done --where "…"` instead, saying where.
- Run `pair progress --session-dir PATH --note "…"` now (at most 160
  characters). After you publish Agreed, run
  `pair progress --session-dir PATH --page ID --note "…"` when you start any
  work a page will report or hand a page to a subagent or a spawned agent, and
  at least every five minutes until you publish the page. Give each subagent or
  spawned agent that command for its page, and leave pages you have not begun
  unstarted.
