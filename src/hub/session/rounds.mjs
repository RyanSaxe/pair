import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { assemble, pageScripts, pageStyles } from "../../build/assemble.mjs";
import { linkProblems } from "../../build/lint.mjs";
import { choiceText } from "../../shared/choices.mjs";
import {
  idPattern,
  orderAgreements,
  pageData,
  pageList,
  roundPattern,
  sourceItem,
} from "../../shared/records.mjs";
import {
  json,
  jsonScript,
  read,
  requireValue,
  timestamp,
} from "../../shared/util.mjs";
import { answersRound } from "./agent.mjs";
import {
  PROGRESS_NOTE_LIMIT,
  requireStarted,
  startPages,
  validProgressNote,
} from "./page-notes.mjs";
import { nextOf } from "./submissions.mjs";

function threadRecord(thread) {
  // A thread on a proposal's card has no round or page. It opens on Work.
  if (thread.proposal) {
    return {
      kind: "thread",
      threadId: thread.id,
      text: thread.messages[0].text,
      label: thread.page,
      proposal: thread.proposal,
    };
  }
  const href = `./${thread.name}.${thread.round}.html${thread.target ? "?target=" + encodeURIComponent(thread.target) : ""}#${encodeURIComponent(thread.topic)}`;
  return {
    kind: "thread",
    threadId: thread.id,
    text: thread.messages[0].text,
    label: thread.anchor,
    topic: thread.topic,
    name: thread.name,
    round: thread.round,
    href,
    ...(thread.target ? { target: thread.target } : {}),
    ...(thread.quote ? { quote: thread.quote } : {}),
    ...(thread.occurrence ? { occurrence: thread.occurrence } : {}),
  };
}

function extractSourceDetails(event, ref) {
  const item = sourceItem(event.payload, ref);
  requireValue(
    item && typeof item.topic === "string",
    `Agreed cites ${ref.kind} ${{ note: ref.noteId, choice: ref.choiceId, answer: ref.answerId }[ref.kind]}, which submission ${ref.submissionId} does not contain.`,
  );
  const text = ref.kind === "choice" ? choiceText(item) : item.text;
  const label = ref.kind === "note" ? item.anchor : item.label;
  requireValue(
    typeof text === "string" && typeof label === "string",
    "Source item has invalid content",
  );
  const { payload } = event;
  requireValue(
    idPattern.test(payload.name || "") &&
      roundPattern.test(payload.round || ""),
    "Invalid source round",
  );
  return { item, text, label, payload };
}

function buildSubmissionSourceRecord(event, ref) {
  const { item, text, label, payload } = extractSourceDetails(event, ref);
  const target =
    typeof item.target === "string" && idPattern.test(item.target)
      ? item.target
      : null;
  const href = `./${payload.name}.${payload.round}.html${target ? "?target=" + encodeURIComponent(target) : ""}#${encodeURIComponent(item.topic)}`;
  return {
    kind: ref.kind,
    submissionId: ref.submissionId,
    text,
    label,
    topic: item.topic,
    name: payload.name,
    round: payload.round,
    href,
    ...(target ? { target } : {}),
    ...(ref.kind === "choice" ? { choice: item } : {}),
    ...(typeof item.quote === "string" ? { quote: item.quote } : {}),
    ...(Number.isInteger(item.occurrence) && item.occurrence > 1
      ? { occurrence: item.occurrence }
      : {}),
  };
}

function validateStartAndNote(start, note) {
  requireValue(
    Array.isArray(start) && start.every((id) => typeof id === "string"),
    "Give --start once for each page you start.",
  );
  requireValue(
    note === undefined ||
      (typeof note === "string" &&
        note.trim() &&
        note.trim().length <= PROGRESS_NOTE_LIMIT &&
        start.length),
    `--note on pair publish is text of at most ${PROGRESS_NOTE_LIMIT} characters about the pages you name with --start.`,
  );
}

function roundMeta(set) {
  return {
    name: set.name,
    round: set.round,
    title: set.title,
    ...(set.plan ? { plan: true } : {}),
  };
}

function publishMoment(pageId, roundComplete) {
  if (pageId === "agreed") return "publish-agreed";
  return roundComplete ? "publish-last-page" : "publish-page";
}

function applyPublishedRecord({ set, pageId, recordPath, version }) {
  if (pageId === "agreed") {
    set.agreed = recordPath;
    set.agreedVersion = version;
    set.agreedAt = timestamp();
    return;
  }
  const slot = set.pages.find((item) => item.id === pageId);
  slot.recordPath = recordPath;
  slot.state = "ready";
  delete slot.note;
  slot.version = version;
  set.generation++;
}

export function rounds(session) {
  const { directory, origin, base, transition, events, pending, view } =
    session;
  function resolveSourceRef(ref) {
    if (ref.kind === "conversation") {
      return { kind: ref.kind, text: ref.text };
    }
    if (ref.kind === "thread") {
      return threadRecord(session.threadSource(ref.threadId));
    }
    const event = events.find((item) => item.id === ref.submissionId);
    requireValue(
      event,
      `Agreed cites submission ${ref.submissionId}, which this session does not have.`,
    );
    return buildSubmissionSourceRecord(event, ref);
  }
  async function resolvePageAgreements(entries) {
    for (const entry of entries) {
      delete entry.sourceRecords;
      if (!entry.sourceRefs) continue;
      entry.sourceRecords = entry.sourceRefs.map((ref) =>
        resolveSourceRef(ref),
      );
    }
  }
  // A round published before threadRecord knew about cards stores such a source
  // with only threadId, text and a broken href, so the hub finds its card here
  // each time it serves the round.
  function withCardSources(record) {
    for (const entry of record.page.agreements ?? []) {
      if (!entry.sourceRecords) continue;
      entry.sourceRecords = entry.sourceRecords.map((source) => {
        const stale = source.kind === "thread" && !source.round;
        const thread = stale && session.threadRecords.get(source.threadId);
        return thread?.proposal ? threadRecord(thread) : source;
      });
    }
    return record;
  }
  const storedPagePath = (set, file) =>
    path.join(directory, "pages", set.round, path.basename(file));
  async function renderPageRound(set, complete, { withPages = true } = {}) {
    const agreed = withCardSources(await read(storedPagePath(set, set.agreed)));
    // The search window's frame fetches each page it shows, so it doesn't carry
    // a round's images.
    const records = withPages
      ? await Promise.all(
          set.pages
            .filter((slot) => slot.recordPath)
            .map((slot) => read(storedPagePath(set, slot.recordPath))),
        )
      : [];
    const ready = new Map(
      records.map((record) => [record.page.id, record.page]),
    );
    const pages = set.pages.map((slot) => ({
      id: slot.id,
      title: slot.title,
      html: ready.get(slot.id)?.html || "",
      pending: !withPages || !slot.recordPath,
      working: slot.state === "active",
    }));
    const all = [agreed.page, ...records.map((record) => record.page)];
    const data = {
      name: set.name,
      round: set.round,
      title: set.title,
      ...(set.plan ? { plan: true } : {}),
      ...(complete && withPages ? {} : { pageMode: "partial" }),
      pages,
      agreements: agreed.page.agreements,
      task: agreed.page.task,
      prototypes: all.flatMap((page) => page.prototypes || []),
    };
    return assemble(data, {
      css: pageStyles(all, set.round),
      js: pageScripts(all, set.round),
      // publishPage checks each page's links when the page publishes, and a
      // page published before that check existed must not keep its round
      // from completing.
      allowUnknownPages: true,
    });
  }
  /* Every round draws fresh on today's frame, so restarting the hub updates every
     session at once. A read-only round that never finished shows the pages it
     published, which can be none, because no frame fills in the rest. */
  function renderRound(round, { readOnly = false } = {}) {
    const set = session.state.roundPages?.[round];
    if (!set) return null;
    const published = set.pages.filter((slot) => slot.recordPath);
    const finished = published.length === set.pages.length;
    return renderPageRound(
      readOnly ? { ...set, pages: published } : set,
      finished,
    );
  }
  async function nextCurrentRound(set, complete, source) {
    const { current } = session.state;
    if (current && current.round === set.round && !complete) return current;
    // Drawing it now refuses a round that can't be drawn.
    try {
      await renderPageRound(set, complete);
    } catch (error) {
      error.statusCode ||= 400;
      throw error;
    }
    return {
      ...roundMeta(set),
      url: base + "/",
      publishedAt: timestamp(),
      source,
    };
  }
  async function commitPageRound(set, source = null) {
    const complete = set.pages.every((slot) => slot.recordPath);
    const current = await nextCurrentRound(set, complete, source);
    const previousRounds = session.state.rounds || [];
    const nextRounds = complete
      ? [
          ...previousRounds,
          {
            ...roundMeta(set),
            publishedAt: current.publishedAt,
            url: `${base}/r/${encodeURIComponent(set.round)}`,
          },
        ]
      : previousRounds;
    await transition({
      ...session.report(),
      openRound: complete ? null : set,
      roundPages: { ...session.state.roundPages, [set.round]: set },
      pageSetGeneration: set.generation,
      current,
      title: set.title,
      rounds: nextRounds,
    });
    // The waiting event puts the round in every pair tab's bell.
    if (complete) {
      await session.addActivity({ kind: "waiting", round: set.round });
    }
    return {
      status: view(),
      url: origin + current.url,
      roundComplete: complete,
      next: await session.nextStep(),
    };
  }
  // requirePlanMark enforces the reviewer's choice on the previous round.
  // After Write a plan or Update the plan, this round must be a plan, and
  // after Back to iterating on a plan round, it must not be one. After any
  // other choice, the agent decides.
  function requirePlanMark(plan) {
    const before = session.state.current;
    if (!before) return;
    const [feedback] = events
      .filter(
        (item) => answersRound(item) && item.payload.round === before.round,
      )
      .toSorted((a, b) => b.sequence - a.sequence);
    const next = feedback && nextOf(feedback.payload);
    requireValue(
      plan || next !== "plan",
      'The reviewer asked for a plan, so this round is a plan. Set "plan": true at the top level of Agreed\'s source.',
      409,
    );
    requireValue(
      !plan || next !== "iterate" || !before.plan,
      `The reviewer chose Back to iterating on plan round ${before.round}, so this round is not a plan. Leave "plan" out of Agreed's source.`,
      409,
    );
  }
  // The command names the kept source by the path in --session-dir, which can
  // differ from the path the hub loaded the session by, such as /var/… and
  // /private/var/… on macOS, so sourceInside compares real paths.
  const sourceInside = async (source) =>
    (await fs.realpath(source).catch(() => "")).startsWith(
      (await fs.realpath(directory)) + path.sep,
    );
  async function validatePublishPreconditions({ html, source }) {
    requireValue(
      !(await pending()).length,
      `The reviewer sent something you have not read. Run pair read --session-dir ${directory} first, then publish.`,
      409,
    );
    requireValue(
      ["ready", "working"].includes(session.stage()),
      "You published every page of this round, and the reviewer has not sent feedback on it yet. Publish the next round after the hub wakes you with their feedback.",
      409,
    );
    requireValue(
      source === undefined ||
        (typeof source === "string" && (await sourceInside(source))),
      "Source must be a directory inside the session directory",
    );
    requireValue(
      jsonScript("session-config").test(html),
      "--file is not a page that pair build wrote. Build the page with pair build, then publish the file it writes.",
    );
    requireValue(
      jsonScript("page-data").test(html),
      "--file is not a page that pair build wrote. Build the page with pair build, then publish the file it writes.",
    );
  }
  async function prepareAgreedRound(record, pages) {
    const slots = pageList(pages);
    requireValue(
      !session.state.openRound,
      "Agreed is already published for this round",
      409,
    );
    requireValue(
      !(session.state.rounds || []).some((item) => item.round === record.round),
      `This session already has a round ${record.round}. Set "round" in Agreed's source to a new round number.`,
      409,
    );
    // guide/pages.md defines the name as a stable ID for the whole
    // session.
    requireValue(
      !session.state.current || record.name === session.state.current.name,
      `Every round of this session has the name "${session.state.current?.name}". Set "name" in the page source to "${session.state.current?.name}".`,
      409,
    );
    requirePlanMark(record.plan === true);
    await resolvePageAgreements(record.page.agreements);
    const previous = session.state.roundPages?.[session.state.current?.round];
    orderAgreements(
      record.page.agreements,
      previous?.agreed
        ? (await read(storedPagePath(previous, previous.agreed))).page
            .agreements
        : [],
    );
    return {
      ...roundMeta(record),
      agreed: null,
      pages: slots,
      generation: 1,
    };
  }
  async function ensureUniquePrototypes(set, page) {
    const used = new Set();
    const files = [
      set.agreed,
      ...set.pages
        .filter((item) => item.recordPath)
        .map((item) => item.recordPath),
    ];
    for (const file of files) {
      const stored = await read(storedPagePath(set, file));
      for (const item of stored.page.prototypes || []) used.add(item.id);
    }
    requireValue(
      !(page.prototypes || []).some((item) => used.has(item.id)),
      "Prototype ID is already used in this round",
      409,
    );
  }
  async function preparePageRound(record) {
    const { page } = record;
    requireValue(
      session.state.openRound,
      `Publish Agreed with this round's page list before any other page: pair publish --file OUT/agreed.html --pages SRC/pages.json --source SRC/agreed --start ID --session-dir ${directory}.`,
      409,
    );
    const set = structuredClone(session.state.openRound);
    requireValue(
      ["name", "round", "title"].every((key) => record[key] === set[key]),
      `Page ${page.id} has a different name, round or title from this round's Agreed. Build it with name "${set.name}", round "${set.round}" and title "${set.title}".`,
      409,
    );
    const slot = set.pages?.find((item) => item.id === page.id);
    requireValue(
      slot && slot.title === page.title,
      `Page ${page.id}, "${page.title}", is not in the page list you published with Agreed. Use an ID and title from that list.`,
      409,
    );
    requireValue(
      !slot.recordPath,
      `You already published page ${page.id} in this round.`,
      409,
    );
    // Agreed's page list contains every page of the round, so publishPage
    // can check a page's links when it publishes. A bad link found only
    // when the round completes would be in a page that can no longer
    // change.
    const badLinks = linkProblems(
      page.html || "",
      `page "${page.id}"`,
      new Set([...set.pages.map((item) => item.id), "agreed", "feedback"]),
    );
    requireValue(!badLinks.length, badLinks.join("\n"));
    await ensureUniquePrototypes(set, page);
    return set;
  }
  async function publishPage({ html, source, pages, start = [], note }) {
    validateStartAndNote(start, note);
    await validatePublishPreconditions({ html, source });
    const record = pageData(html);
    const { page } = record;
    requireValue(
      page.id === "agreed" || pages === undefined,
      "Give --pages only when you publish Agreed.",
    );
    const set =
      page.id === "agreed"
        ? await prepareAgreedRound(record, pages)
        : await preparePageRound(record);
    const opening = page.id === "agreed" && !session.state.current;
    const recordDir = path.join(directory, "pages", record.round);
    await fs.mkdir(recordDir, { recursive: true, mode: 0o700 });
    const recordPath = path.join(
      recordDir,
      `${page.id}.${crypto.randomUUID()}.json`,
    );
    const recordBytes = json(record);
    await fs.writeFile(recordPath, recordBytes, { mode: 0o600, flag: "wx" });
    const version = crypto
      .createHash("sha256")
      .update(recordBytes)
      .digest("hex");
    let result;
    try {
      applyPublishedRecord({ set, pageId: page.id, recordPath, version });
      // The pages start in the commit that publishes this page, so a refused
      // publish starts none of them.
      startPages(set, start, note?.trim());
      requireStarted(set);
      result = await commitPageRound(set, source);
      if (opening) {
        result.next = `${session.browserLine(result.url)} Then: ${result.next}`;
      }
    } catch (error) {
      // When a publish fails, publishPage removes the record it wrote, so no
      // file of a page that never published stays.
      await fs.rm(recordPath, { force: true });
      throw error;
    }
    return {
      ...result,
      moment: publishMoment(page.id, result.roundComplete),
      page: {
        id: page.id,
        round: record.round,
        version,
        recordPath,
      },
    };
  }
  function validatePageProgress(data) {
    requireValue(
      session.state.openRound && session.stage() === "working",
      "Publish Agreed first",
      409,
    );
    requireValue(
      validProgressNote(data.note),
      `A progress note is text of at most ${PROGRESS_NOTE_LIMIT} characters`,
    );
    requireValue(
      Array.isArray(data.start) && data.start.length > 0,
      "Name each page you start with --page ID. pair publish marks a page finished, so you never need to.",
    );
  }
  async function pageProgress(data, { holder = true } = {}) {
    // Between rounds, the stage is "working" only after the agent read the
    // feedback on the last round, and then the next round's Agreed comes next.
    const { current } = session.state;
    if (current && !session.state.openRound && session.stage() !== "working") {
      const next = holder ? ` ${await session.nextStep()}` : "";
      requireValue(
        false,
        `Every page of round ${current.round} is published, so the round has no page to start.${next}`,
        409,
      );
    }
    validatePageProgress(data);
    const set = structuredClone(session.state.openRound);
    if (startPages(set, data.start, data.note?.trim())) set.generation++;
    await transition({
      openRound: set,
      roundPages: { ...session.state.roundPages, [set.round]: set },
      pageSetGeneration: set.generation,
      report: { ...session.state.report, at: timestamp() },
    });
    return {
      status: view(),
      ...(holder ? { next: await session.nextStep() } : {}),
    };
  }
  // The search window's frame for a published round, without the round's pages.
  function renderForPreview(round) {
    requireValue(
      Object.hasOwn(session.state.roundPages || {}, round),
      "Unknown round",
      404,
    );
    return renderPageRound(session.state.roundPages[round], true, {
      withPages: false,
    });
  }
  function roundEntry(round) {
    const entry = (session.state.rounds || []).find(
      (item) => item.round === round,
    );
    if (entry) {
      return {
        ...entry,
        path: path.join(
          directory,
          "rounds",
          `${entry.name}.${entry.round}.html`,
        ),
      };
    }
    if (session.state.current?.round === round) return session.state.current;
    return null;
  }
  function pageSet(round) {
    requireValue(roundPattern.test(round || ""), "Invalid round");
    requireValue(
      Object.hasOwn(session.state.roundPages || {}, round),
      "Unknown round",
      404,
    );
    const set = session.state.roundPages[round];
    return {
      round,
      generation: set.generation,
      complete: set.pages.every((slot) => slot.recordPath),
      pages: [
        {
          id: "agreed",
          title: "Agreed so far",
          state: "ready",
          version: set.agreedVersion,
        },
        ...set.pages.map(({ id, title, state, version }) => ({
          id,
          title,
          state,
          version,
        })),
      ],
    };
  }
  async function pageRecord(round, id, version) {
    const manifest = pageSet(round);
    requireValue(
      idPattern.test(id || "") && /^[0-9a-f]{64}$/.test(version || ""),
      "Invalid page or version",
    );
    const slot = manifest.pages.find((item) => item.id === id);
    requireValue(slot && slot.version === version, "Unknown page version", 404);
    const set = session.state.roundPages[round];
    return withCardSources(
      await read(
        storedPagePath(
          set,
          id === "agreed"
            ? set.agreed
            : set.pages.find((item) => item.id === id).recordPath,
        ),
      ),
    );
  }
  async function prototype(round, id) {
    requireValue(idPattern.test(id || ""), "Invalid prototype ID");
    const manifest = pageSet(round);
    for (const slot of manifest.pages.filter((item) => item.version)) {
      const record = await pageRecord(round, slot.id, slot.version);
      const item = record.page.prototypes?.find((entry) => entry.id === id);
      if (item) return item;
    }
    requireValue(false, "Unknown prototype", 404);
  }
  return {
    publishPage,
    pageProgress,
    roundEntry,
    renderForPreview,
    renderRound,
    pageSet,
    pageRecord,
    prototype,
  };
}
