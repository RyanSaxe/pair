# Writing

Use these rules for every page, Agreed item, proposal, and thread reply. Write
the facts, choices, reasons, and consequences. Leave out commentary about the
page or the reply itself.

Also follow the writing skills your agent CLI lists, the writing rules in the
instructions it loads, and what the reviewer asked of your writing. Where one of
them disagrees with this file, follow that one. Name each of them in the brief
of every subagent that writes a page.

## Write for the reviewer

Write from what the reviewer knows: what they said in the chat and in threads,
and what earlier pages explained. Explain each term they have not seen in plain
words, where it first appears. Write "the nightly job that re-sends failed
receipts", not "the replayer", until the page has said what the replayer is.

When an everyday word has a narrower meaning in the field, write the narrower
meaning out. Write "the client chooses a replica in proportion to its free
capacity", not "the client chooses a random replica".

Make each label over a number say whether the number is a setting or a result.
Write "Retry limit" or "Measured retries per order", not "Retries per order".

Show with a figure what a figure can show, and write prose only for what it
cannot. Cut each paragraph, table, and block that does not change what the
reviewer understands or decides.

## Write concrete sentences

Name the actor. Use "is", "has", or "contains" when one of those words states
the fact plainly. Otherwise use a specific verb.

| Avoid | Write |
| --- | --- |
| "The answer travels with feedback." | "The feedback batch includes the answer in `items`." |
| "The round closes open points." | "Move the settled choice to Agreed before you remove its page." |
| "The build enforces a limit on labels." | "`checkLabels()` refuses a label over 24 characters." |

Give a reason with every judgment. Write "One Redis cache is simpler because
four web processes read one copy", not "One Redis cache is simpler".

A heading, a card title, and an option label are labels. Write "Retry policy",
not "Retries are the risk here". Make the claim in a sentence under the label.
Use a question as a heading only for a decision the reviewer must answer.

Say each thing once. Do not open a section by restating its heading.

## Build plain sentences

Write sentences the way you would say them to the reviewer.

- Use the active voice and the usual order: who acts, the action, then what it
  acts on.
- Keep a sentence to one idea and about twenty words. Split a compound sentence
  into two.
- Put each limiting word, such as "only", "never", or "not", next to what it
  changes.
- Use a verb for an action. Write "the hub retries the charge", not "the hub
  performs a retry of the charge".
- Use one word for one thing on a page, and keep it.
- Put a condition before the action it controls.
- Keep the small words, such as "the", "a", "is", and "that".

## Avoid these

- **Em dashes, en dashes, and prose semicolons.** Use a period, a comma, or
  "to".
- **Personification**, which is writing a thing as if it did what only a person
  does. Write "the deploy fails unless the migration runs first", not "the
  schema wants a migration before the deploy". When a file, page, or field
  "holds", "carries", "knows", or "wants" something, name who acts and what they
  do.
- **A fragment in place of a claim.** Write "one hub process serves every live
  session", not "one hub, many sessions".
- **Inverted word order or an aphorism.** Write "they know only what the plan
  shows", not "anything the plan does not show, they do not know".
- **Metaphor.** Write "every request reads the cache before it reads the
  database", not "the cache is the beating heart of the request path".
- **Your own care as the subject.** Cut "after careful consideration" and give
  the reason.
- **A vague word where you have a number.** Write "the endpoint takes 1.9s at
  200 requests a second", not "the endpoint is slow under load".
- **A symptom without its cause.** Write "each retry opens a new connection, so
  a 30-second outage leaves 400 sockets in TIME_WAIT", not "retries sometimes
  make the outage worse".
- **Denial.** Write "the public methods keep their signatures, and the storage
  layer changes", not "this is not a rewrite, it is a refactor".
- **The page describing itself.** Cut "the table below compares the three
  options".
- **Filler.** Delete a sentence if it would still make sense with the project's
  names and numbers removed. Check the first sentence under each heading, the
  last sentence of each section, and each option's consequence first.
- **Decoration that repeats nearby text**, such as a label, badge, or caption
  that says what the heading says.

## Check before you publish

Read every line of the page or reply, captions and option lines too, with only
what the reviewer knows. Rewrite each sentence they would need to read twice,
each label they could take for something else, and each term they have not seen.

If you would not say a sentence out loud to the reviewer, do not write it,
whatever these rules say. Keep the names, the numbers, and the reasons.
