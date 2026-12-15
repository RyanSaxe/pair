---
name: writing
description: "Read before writing or changing text that an agent or a person reads in pair: the installed skill, the component reference, the lines the hub and commands print, the READMEs, docs, AGENTS.md, and the repository skills. It names each text's reader and gives the sentence rules, what personification is and why pair's text avoids it, pair's terms, and the checks to run before you finish."
metadata:
  # npx skills add searches .agents/skills/ too, and skips a skill marked
  # internal unless INSTALL_INTERNAL_SKILLS=1 is set.
  internal: true
---

# Writing for pair

pair's text has two kinds of reader. An agent reads the installed skill, the MCP
instructions, the component reference, and every line the hub and commands
print, and acts on each sentence during a session. People read the READMEs and
`docs/`. Both read each sentence literally, so each sentence states what a thing
is or does.

## The text and its reader

| Text | Files | Reader |
| --- | --- | --- |
| The installed skill | `SKILL.md` and the guides beside it, in `skills/pair/` and `packages/pair/skills/pair/` | The agent running a pair session |
| Component reference | `packages/mcp/references/components.md` | The agent authoring HTML or TSX pages |
| Prompts and errors | `PAIR_MCP_INSTRUCTIONS` in `packages/mcp/src/server.ts`, plugin `afterTool` guidance in `packages/pair/src/plugin-guidance.ts`, wake lines, CLI help in `packages/pair/src/cli.ts` and `packages/mcp/src/cli.ts`, and errors across `packages/` | The agent in the middle of its task |
| READMEs and docs | `README.md`, `packages/*/README.md`, `docs/` | A person installing, using, or changing pair |
| Repository instructions | `AGENTS.md`, `.agents/skills/` | An agent changing pair |

## Sentences

Write plain, direct prose:

- Never use em dashes or prose semicolons. Split long thoughts into two clear
  sentences or join them with a comma and conjunction.
- A fragment does not stand in for a claim. Write "One hub process serves every
  live session", not "One hub, many sessions."
- A sentence keeps the usual word order and states its fact plainly, with no
  aphorism. Write "They know only what the plan shows", not "Anything the plan
  does not show, they do not know."

## Personification

Personification is writing a thing as the actor of an action it does not
perform, or as having a thought, a wish, or an intention that only a person has:
a line of text that runs a command, a submission that wakes someone, a field
that knows a value. pair's text avoids it because the reader of a personified
sentence cannot tell who acts, and in pair the actor is what the reader needs to
know.

- An agent acts on skills and prompts one sentence at a time. When a sentence
  makes a file, a line of text, or a page the actor, the agent does not learn
  that the step is its own to do, or which program does it.
- A person debugging pair looks for the code that performs each action. After a
  sentence with the wrong actor, they search the wrong package, or look for a
  component that does not exist.
- A sentence with a figurative verb has no mechanism in it. "The hub knows the
  session" does not say how. "The hub matches the session by collection ID"
  names the lookup key, which is what to check when routing fails.
- Some ordinary words are also pair's terms. A proposal is a card of work, and a
  round is a published revision group in a session. A reader takes a sentence in
  which a page "proposes" a change as a statement about those terms.

A verb whose subject performs it is not personification: the TSX compiler
refuses a page, the hub wakes the agent, the overlay stores the draft, a page
renders. Judge each sentence by whether its subject performs its verb, not by
the verb alone.

| Before | After | Why |
| --- | --- | --- |
| The handoff prompt runs the build in any agent. | The reviewer gives the handoff prompt to an agent, and that agent implements the settled plan. | A prompt runs nothing. The agent receiving the prompt performs the work. |
| A submission to an offline target wakes no one. | The hub sends no wake event when no live lease holds the target. | The hub sends wake events. A submission is data. |
| The hub restarts itself when plugins change. | `pair-mcp` checks `/health`, requests shutdown on a fingerprint mismatch, and starts a fresh hub. | `pair-mcp` triggers the restart. Nothing restarts the hub on its own. |

## Terms

Use one name for one thing, in one file and across skills, prompts, and docs.

| Term | Meaning |
| --- | --- |
| hub | The local HTTP and SSE server from `@ryansaxe/pair-server`, listening on `127.0.0.1:4747` unless `PAIR_HUB_PORT` names another port. |
| artifact | One HTML page, TSX page, or proxied local URL managed by the hub under `/a/<id>`. |
| collection | A multi-page workspace managed by the hub under `/s/<id>`, handled by a generic provider or a hub plugin matching `providerId`. |
| session | A pair plugin collection (`providerId: "pair"`) organized into rounds, Agreed, Work proposals, and validated Plan snapshots. |
| round | The pages published together in a pair session, answered by the reviewer with feedback or threads. |
| Agreed | The session view showing the settled task and alignments. |
| decision | An open choice on a TSX page (`Decision` component) that the reviewer settles. |
| alignment | A settled decision recorded in Agreed. |
| overlay | The Preact Shadow DOM annotation dock, popovers, Bell inbox, Command Sheet, and drawing stage from `@ryansaxe/pair-overlay`. |
| reviewer | The person who reads pages in the browser and sends feedback or thread replies. |
| proposal | A card of work in the session's Work view that the reviewer can start, decline, or comment on. |
| plan | A session round validated with zero open decisions when transitioning to `phase: "plan"`. |
| agent CLI | Claude Code, Codex, Copilot CLI, pi, opencode, or Antigravity CLI, supported by `@ryansaxe/pair-wake` or a custom `wake.provider` command. |

## Instructions for the agent

Skills, component references, and prompts are instructions: each sentence says
what the agent does next.

- Write each step as an instruction to the agent: "Call `read_artifact` before
  calling `update_artifact`."
- Give exact tool names, parameters, and resource URIs (for example,
  `pair://references/components.md`), never relative Markdown links inside
  agent-facing resources.
- Put a condition before the action it controls: "When a page has open
  decisions, remove every `Decision` control before switching to
  `phase: "plan"`."
- State each rule in one file and reference that tool or resource URI in others.
- Leave out what the agent does not need in order to act: how the overlay draws
  a widget, why the reviewer chose an option, how the hub lays out files on
  disk, or design history. Put architecture and rationale in `docs/`.

## README and docs

- `README.md` says what pair is and does and that it is named for pair
  programming, shows one or two screenshots, and gives the install. It links to
  `docs/` for everything else, names no particular agent CLI, and has no FAQ.
- Describe the current behavior, and check it at its source before you write it.
  Do not document a feature that has not shipped.

## Before you finish

1. Read each changed sentence again against this skill. Check for em dashes,
   prose semicolons, and personification.
2. Run `prek run --all-files`, which checks Markdown formatting with `rumdl` and
   checks formatting and lint across the repository.
