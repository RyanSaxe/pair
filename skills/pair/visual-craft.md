# Visual craft

Choose each component by what the reviewer needs to see to judge the page. Put
what matters most first. Before each decision, code block, or figure, write only
what the reviewer needs in order to read it.

| To show | Use |
| --- | --- |
| A flow, structure, sequence, or state | `Diagram` |
| Source code or a change to it | `CodeView` |
| Numbers over time or across categories | `Chart` or `Plot` |
| Rows the reviewer compares or looks up | `Table` or `DataTable` |
| An equation | `Formula` |
| An interface that exists | A real rendered screenshot, or the running app through `attach_url` |
| An interface that does not exist yet | A clickable prototype with real states |
| An open choice | `Decision`, next to the thing it is about |

## Leave out decoration

- Never put a row of `Badge` pills above a heading, and leave `badge` off
  `Page`. Use `Badge` only beside the item it describes, for a real state or
  value, such as "Failing" in a test row. A badge for a round, a version, a
  topic, or "Verified" repeats text or makes a claim the page should prove.
- Do not wrap every paragraph in a `Card` or `Callout`. Use `Card` for an object
  with its own content, and `Callout` for the one thing the reviewer must not
  miss.
- Use `Metric` only for a number you measured or were given, with its source
  nearby.
- Do not add gradients, emoji, icons, or uppercase labels above headings that
  say nothing new.
- Do not color a preferred option green or an alternative red. Say "Recommended"
  in words.

## Show real visual proof

When options differ in something the reviewer can see or operate, show real
rendered screenshots (captured from the running app or prototype and embedded as
`data:` URIs or uploaded to the hub) or a clickable prototype (built in React on
the page, in a scratch directory, or in a separate git worktree and exposed
through `attach_url`). This applies to every layout, visual style, flow, chart,
or interaction choice, and to every build review of a visual change.

Never use fake mocks, gray placeholder boxes, ASCII art, or walls of prose to
represent a UI choice.

- Render every option with the same content, at the same size, and in the same
  states, so only the difference stands out.
- Put two or three narrow options side by side with `grid gap-4 md:grid-cols-2`.
  Put wide ones in `Tabs`, or one under another.
- Give each figure the same name as its option in the `Decision`, and put the
  `Decision` directly after the figures.
- Base any visual comparison of an existing screen on real screenshots of that
  screen with real text, spacing, and data. Never hand-draw an approximation.
- Make an interaction work. When the choice is how something opens, drags, or
  animates, publish a clickable prototype the reviewer can operate.
- On build reviews, capture real before and after browser screenshots at desktop
  and 375px widths (with `?pair_preview=1` on live hub pages) to prove the
  running change works.
- Use a plain `Decision` without figures only when a label and one line are
  enough to judge each option.

Say what is real. Label a prototype as a prototype, and say which parts do
nothing. Never show invented data, test results, or running work as if it were
real.

## Prototypes

Build a prototype from React state on the page, as a self-contained HTML
artifact with inline styles and scripts, or in a separate git worktree served
through `attach_url`. Give it the states the reviewer must judge, such as empty,
loading, error, and long text. Design for the width it will have, and check it
at 375px. Use real project code or real rendered screenshots where you can, so
the reviewer judges the product and not a stub.

## Code

- Use `CodeView` for source code, never a bare block.
- For a change, pass `before` and `after` with `file` and `language`. Pass the
  whole function or section, and set `startLine` to its real line.
- Show each file's change as its own diff, and only the changes the reviewer
  needs to judge. Say what you left out.
- For a visual change, show a before and an after screenshot at the same size.

## Diagrams

Pass Mermaid text in `source`. `Diagram` ignores children.

```tsx
<Diagram
  source={`flowchart LR
  A["Checkout API"] --> B["PaymentClient"] --> C["Gateway"]`}
  caption="The client trips after five failures. The gateway times out at 8 s."
/>
```

- Write one Mermaid statement per line, and quote every label that has spaces or
  punctuation.
- Put one to three words in a node, and the sentence in the caption.
- Use a flowchart for a structure or a loop, a sequence diagram when the order
  of calls is the point, and a state diagram for modes.
- Point an edge at a group when the relation is about the whole group.
- Group related steps, and label each group.
- Do not set fixed colors in `classDef`, because they do not change with the
  theme.
- Leave a diagram out when one sentence says the same thing.

## Charts

Start a bar chart's value axis at zero. Label axes with units. Name the source
and the date of the data in `caption`. Label lines directly when there are few,
and drop a legend that repeats the labels.
