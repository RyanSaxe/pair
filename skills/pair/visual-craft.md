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
| An interface that exists | A screenshot, or the running app through `attach_url` |
| An interface that does not exist yet | A working prototype with real states |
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

## Show options

When options differ in something the reviewer could see, show each one. This
covers a layout, a flow, a structure, code, a chart, or an interaction. Never
describe a UI choice only in prose or in a table of adjectives.

- Render every option with the same content, at the same size, and in the same
  states, so only the difference stands out.
- Put two or three narrow options side by side with `grid gap-4 md:grid-cols-2`.
  Put wide ones in `Tabs`, or one under another.
- Give each figure the same name as its option in the `Decision`, and put the
  `Decision` directly after the figures.
- Draw a mock of an existing screen from a screenshot of that screen, with its
  real text, spacing, and data. Never hand-draw an approximation, and never use
  gray boxes or placeholder text in place of an interface.
- Make an interaction work. When the choice is how something opens, drags, or
  animates, publish a prototype the reviewer can operate.
- Use a plain `Decision` without figures only when a label and one line are
  enough to judge each option.

Say what is real. Label a prototype as a prototype, and say which parts do
nothing. Never show invented data, test results, or running work as if it were
real.

## Prototypes

Build a prototype from React state on the page, or as its own HTML artifact with
its styles and scripts inline. Give it the states the reviewer must judge, such
as empty, loading, error, and long text. Design for the width it will have, and
check it at 375px. Use real project code or a screenshot where you can, so the
reviewer judges the product and not the mock.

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
