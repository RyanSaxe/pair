import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { FeedbackBatchSchema, ThreadSchema } from "@ryansaxe/pair-protocol";
import type { AgentLease } from "@ryansaxe/pair-protocol";
import {
  DEFAULT_HUB_HOST,
  resolveConfigDir,
  resolveHubPort,
  resolveStateDir,
} from "@ryansaxe/pair-server";
import { detectCurrentAgent } from "@ryansaxe/pair-wake";
import { z } from "zod";
import { printReadOverview, printThreadSummary } from "./cli-format.ts";
import type { PairCliIo, ParsedCliArgs, ResolvedCliIo } from "./cli-args.ts";
import { parseCliArgs, resolveCliIo } from "./cli-args.ts";
import type { PairAgreedItem, PairAgreedTask } from "./session-types.ts";
import { SessionPhaseSchema } from "./workflow.ts";
import type { SessionPhase } from "./workflow.ts";

export { parseCliArgs, resolveCliIo };
export type { PairCliIo, ParsedCliArgs, ResolvedCliIo };

const DEFAULT_LEASE_TTL_MS = 30 * 60_000;

export interface EffectiveHubHost {
  readonly bindHost: string;
  readonly connectHost: string;
  readonly publicHost?: string;
}

export function resolveEffectiveHubHost(
  env: NodeJS.ProcessEnv,
): EffectiveHubHost {
  const rawHubHost = env.PAIR_HUB_HOST?.trim();
  const rawPublicHost = env.PAIR_HOST?.trim();
  const bindHost = rawHubHost || rawPublicHost || DEFAULT_HUB_HOST;
  const connectHost =
    bindHost === "0.0.0.0" || bindHost === "::" ? DEFAULT_HUB_HOST : bindHost;
  return rawPublicHost
    ? { bindHost, connectHost, publicHost: rawPublicHost }
    : { bindHost, connectHost };
}

export function resolveHubBaseUrl(env: NodeJS.ProcessEnv): string {
  const explicit = env.PAIR_HUB_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const { connectHost } = resolveEffectiveHubHost(env);
  const port = resolveHubPort(env);
  return `http://${connectHost}:${port}`;
}

export function probePortStatus(
  host: string,
  port: number,
): Promise<"free" | "in-use"> {
  if (port === 0) return Promise.resolve("free");
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once("error", () => resolve("in-use"));
    tester.once("listening", () => {
      tester.close(() => resolve("free"));
    });
    tester.listen(port, host);
  });
}

export function formatCheckSummary(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly portStatus: "free" | "in-use";
  readonly codexStatus: string;
}): string[] {
  const host = resolveEffectiveHubHost(options.env);
  const port = resolveHubPort(options.env);
  const stateDir = resolveStateDir(options.env);
  const configDir = resolveConfigDir(options.env);
  const wake = options.env.PAIR_WAKE?.trim() || "live";
  const lines = [`hub host: ${host.bindHost}`];
  if (host.publicHost && host.publicHost !== host.bindHost) {
    lines.push(`public host: ${host.publicHost}`);
  }
  lines.push(
    `hub port: ${port} (${options.portStatus})`,
    `hub url: ${resolveHubBaseUrl(options.env)}`,
    `state dir: ${stateDir}`,
    `config dir: ${configDir}`,
    `wake: ${wake}`,
    `codex rules: ${options.codexStatus}`,
  );
  return lines;
}

const HubErrorSchema = z.object({ error: z.string() });
const HealthPluginsSchema = z.object({
  ok: z.boolean().optional(),
  plugins: z.array(z.string()).optional(),
});

export async function checkMissingPairPlugin(
  io: ResolvedCliIo,
): Promise<string | null> {
  const base = resolveHubBaseUrl(io.env);
  try {
    const res = await io.fetchImpl(`${base}/health`);
    if (!res.ok) return null;
    const raw: unknown = await res.json().catch(() => null);
    const parsed = HealthPluginsSchema.safeParse(raw);
    if (!parsed.success || !Array.isArray(parsed.data.plugins)) return null;
    if (parsed.data.plugins.includes("pair")) return null;
    return `A standalone artifact hub is running on ${base} without the pair session plugin. Stop it or run "pair hub" on a dedicated port.`;
  } catch {
    return null;
  }
}

function isConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  if (
    msg.includes("fetch failed") ||
    msg.includes("econnrefused") ||
    msg.includes("econnreset") ||
    msg.includes("enotfound")
  ) {
    return true;
  }
  const cause: unknown = Reflect.get(error, "cause");
  if (typeof cause === "object" && cause !== null) {
    const code: unknown = Reflect.get(cause, "code");
    return (
      code === "ECONNREFUSED" || code === "ECONNRESET" || code === "ENOTFOUND"
    );
  }
  return false;
}

async function hubRequest(options: {
  readonly io: ResolvedCliIo;
  readonly pathname: string;
  readonly method?: string;
  readonly body?: unknown;
}): Promise<{ readonly status: number; readonly data: unknown }> {
  const base = resolveHubBaseUrl(options.io.env);
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {};
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  let res: Response;
  try {
    res = await options.io.fetchImpl(`${base}${options.pathname}`, init);
  } catch (error) {
    if (isConnectionError(error)) {
      throw new Error(
        `Could not reach the pair hub at ${base}. Start the hub with "pair hub" or check PAIR_HUB_PORT / PAIR_HUB_HOST.`,
        { cause: error },
      );
    }
    throw error;
  }
  const data: unknown = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function reportHubFailure(
  io: ResolvedCliIo,
  status: number,
  data: unknown,
): Promise<number> {
  if (status === 404) {
    const pluginHint = await checkMissingPairPlugin(io);
    if (pluginHint) {
      io.err(pluginHint);
      return 1;
    }
  }
  const parsed = HubErrorSchema.safeParse(data);
  const msg = parsed.success
    ? parsed.data.error
    : `Hub returned HTTP ${status}.`;
  io.err(msg);
  return 1;
}

const SessionResponseSchema = z.object({
  session: z.object({
    id: z.string(),
    title: z.string(),
    round: z.number(),
    phase: z.string(),
    agreed: z
      .object({
        task: z
          .object({
            eyebrow: z.string().optional(),
            title: z.string(),
            summary: z.string().optional(),
          })
          .optional(),
        items: z
          .array(
            z.object({
              id: z.string().optional(),
              title: z.string(),
              detail: z.string().optional(),
              badge: z.enum(["New", "Updated"]).optional(),
              sourceLabel: z.string().optional(),
              sourceQuote: z.string().optional(),
            }),
          )
          .default([]),
      })
      .optional(),
  }),
  href: z.string().optional(),
  liveness: z.string().optional(),
});

function buildDefaultStartLease(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): AgentLease | null {
  if (args.booleans.has("offline")) return null;
  const detected = detectCurrentAgent(io.env, { cwd: io.cwd });
  const now = Date.now();
  return {
    holderId: detected ? detected.id : `cli-${process.pid}`,
    cli: args.flags.get("cli") ?? (detected ? detected.cli : "generic"),
    pid: detected?.pid ?? process.pid,
    startedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + DEFAULT_LEASE_TTL_MS).toISOString(),
  };
}

export async function runStartCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const title = args.flags.get("title") ?? args.positionals[0];
  if (!title) {
    io.err(
      "Usage: pair start --title TITLE [--id ID] [--phase iterate|plan|build] [--namespace NS] [--cli CLI] [--offline]",
    );
    return 1;
  }
  const id = args.flags.get("id");
  const namespace = args.flags.get("namespace");
  const phase = args.flags.get("phase");
  const lease = buildDefaultStartLease(args, io);
  const res = await hubRequest({
    io,
    pathname: "/api/pair/sessions",
    method: "POST",
    body: {
      title,
      ...(id ? { id } : {}),
      ...(namespace ? { namespace } : {}),
      ...(phase ? { phase } : {}),
      ...(lease ? { lease } : {}),
    },
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  const parsed = SessionResponseSchema.parse(res.data);
  const base = resolveHubBaseUrl(io.env);
  const href = parsed.href ?? `/s/${parsed.session.id}/agreed`;
  io.out(`session: ${parsed.session.id}`);
  io.out(`liveness: ${parsed.liveness ?? "live"}`);
  io.out(`url: ${base}${href}`);
  return 0;
}

export async function runStatusCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const sessionId = args.flags.get("session") ?? args.positionals[0];
  if (!sessionId) {
    io.err("Usage: pair status --session ID [--json]");
    return 1;
  }
  const res = await hubRequest({
    io,
    pathname: `/api/pair/sessions/${encodeURIComponent(sessionId)}`,
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  if (args.booleans.has("json")) {
    io.out(JSON.stringify(res.data, null, 2));
    return 0;
  }
  const parsed = SessionResponseSchema.parse(res.data);
  io.out(
    `${parsed.session.id} (${parsed.liveness ?? "offline"}) round ${parsed.session.round} [${parsed.session.phase}] ${parsed.session.title}`,
  );
  return 0;
}

function resolvePublishSource(
  args: ParsedCliArgs,
  cwd: string,
): { readonly content: string; readonly inferredKind: "html" | "tsx" } | null {
  const filePath = args.flags.get("file");
  if (filePath) {
    const abs = path.resolve(cwd, filePath);
    const inferredKind = abs.toLowerCase().endsWith(".tsx") ? "tsx" : "html";
    return { content: readFileSync(abs, "utf8"), inferredKind };
  }
  const inlineTsx = args.flags.get("tsx");
  if (inlineTsx !== undefined) {
    return { content: inlineTsx, inferredKind: "tsx" };
  }
  const inlineHtml = args.flags.get("html");
  if (inlineHtml !== undefined) {
    return { content: inlineHtml, inferredKind: "html" };
  }
  return null;
}

function parseOptionalRoundFlag(
  raw: string | undefined,
):
  | { readonly ok: true; readonly value?: number }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined) return { ok: true };
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed > 0) {
    return { ok: true, value: parsed };
  }
  return {
    ok: false,
    error: `Invalid --round value "${raw}". Expected a positive integer.`,
  };
}

function parseOptionalPhaseFlag(
  raw: string | undefined,
):
  | { readonly ok: true; readonly value?: SessionPhase }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined) return { ok: true };
  const parsed = SessionPhaseSchema.safeParse(raw);
  if (parsed.success) return { ok: true, value: parsed.data };
  return {
    ok: false,
    error: `Invalid phase "${raw}". Expected "iterate", "plan", or "build".`,
  };
}

function resolvePublishKind(
  flagKind: string | undefined,
  inferredKind: "html" | "tsx",
): "html" | "tsx" | null {
  if (!flagKind) return inferredKind;
  if (flagKind === "html" || flagKind === "tsx") return flagKind;
  return null;
}

function formatPublishedPageUrl(options: {
  readonly base: string;
  readonly sessionId: string;
  readonly pageId: string;
  readonly round?: number;
  readonly responseData: unknown;
}): string {
  const sid = encodeURIComponent(options.sessionId);
  const pid = encodeURIComponent(options.pageId);
  const parsed = SessionResponseSchema.safeParse(options.responseData);
  const latestRound = parsed.success ? parsed.data.session.round : undefined;
  const isOlderRound =
    options.round !== undefined &&
    latestRound !== undefined &&
    options.round !== latestRound;
  const pagePath = isOlderRound
    ? `/s/${sid}/r/${options.round}/p/${pid}`
    : `/s/${sid}/p/${pid}`;
  return `${options.base}${pagePath}`;
}

const PHASE_USAGE =
  "Usage: pair phase --session ID (<iterate|plan|build> | --phase iterate|plan|build) [--round N] [--json]";

function parsePhaseArgs(args: ParsedCliArgs):
  | {
      readonly ok: true;
      readonly sessionId: string;
      readonly phase: SessionPhase;
      readonly round?: number;
    }
  | { readonly ok: false; readonly error: string } {
  const sessionFlag = args.flags.get("session");
  const sessionId = sessionFlag ?? args.positionals[0];
  const rawPhase =
    args.flags.get("phase") ??
    (sessionFlag ? args.positionals[0] : args.positionals[1]);
  if (!sessionId || !rawPhase) return { ok: false, error: PHASE_USAGE };
  const phase = parseOptionalPhaseFlag(rawPhase);
  if (!phase.ok) return phase;
  if (!phase.value) return { ok: false, error: PHASE_USAGE };
  const round = parseOptionalRoundFlag(args.flags.get("round"));
  if (!round.ok) return round;
  return { ok: true, sessionId, phase: phase.value, round: round.value };
}

export async function runPhaseCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const parsedArgs = parsePhaseArgs(args);
  if (!parsedArgs.ok) {
    io.err(parsedArgs.error);
    return 1;
  }
  const { sessionId, phase, round } = parsedArgs;
  const res = await hubRequest({
    io,
    pathname: `/api/pair/sessions/${encodeURIComponent(sessionId)}/phase`,
    method: "POST",
    body: {
      phase,
      ...(round === undefined ? {} : { round }),
    },
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  if (args.booleans.has("json")) {
    io.out(JSON.stringify(res.data, null, 2));
    return 0;
  }
  const parsed = SessionResponseSchema.parse(res.data);
  const base = resolveHubBaseUrl(io.env);
  const href =
    parsed.href ?? `/s/${encodeURIComponent(parsed.session.id)}/agreed`;
  io.out(`phase: ${parsed.session.phase}`);
  io.out(`round: ${parsed.session.round}`);
  io.out(`url: ${base}${href}`);
  return 0;
}

function parsePublishFlags(
  args: ParsedCliArgs,
  inferredKind: "html" | "tsx",
):
  | {
      readonly ok: true;
      readonly kind: "html" | "tsx";
      readonly status: string;
      readonly round?: number;
      readonly phase?: SessionPhase;
    }
  | { readonly ok: false; readonly error: string } {
  const kind = resolvePublishKind(args.flags.get("kind"), inferredKind);
  if (!kind) {
    return {
      ok: false,
      error: 'Invalid --kind value. Expected "html" or "tsx".',
    };
  }
  const round = parseOptionalRoundFlag(args.flags.get("round"));
  if (!round.ok) return round;
  const phase = parseOptionalPhaseFlag(args.flags.get("phase"));
  if (!phase.ok) return phase;
  return {
    ok: true,
    kind,
    status: args.flags.get("status") ?? "published",
    round: round.value,
    phase: phase.value,
  };
}

export async function runPublishCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const sessionId = args.flags.get("session");
  const pageId = args.flags.get("page");
  const title = args.flags.get("title") ?? pageId;
  const source = resolvePublishSource(args, io.cwd);
  if (!sessionId || !pageId || !title || !source) {
    io.err(
      "Usage: pair publish --session ID --page PAGE_ID [--title TITLE] (--file PATH | --html HTML | --tsx TSX) [--kind html|tsx] [--round N] [--phase iterate|plan|build] [--status published|started|pending]",
    );
    return 1;
  }
  const opts = parsePublishFlags(args, source.inferredKind);
  if (!opts.ok) {
    io.err(opts.error);
    return 1;
  }
  const res = await hubRequest({
    io,
    pathname: `/api/pair/sessions/${encodeURIComponent(sessionId)}/pages`,
    method: "POST",
    body: {
      id: pageId,
      title,
      kind: opts.kind,
      content: source.content,
      status: opts.status,
      ...(opts.round === undefined ? {} : { round: opts.round }),
      ...(opts.phase ? { phase: opts.phase } : {}),
    },
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  const pageUrl = formatPublishedPageUrl({
    base: resolveHubBaseUrl(io.env),
    sessionId,
    pageId,
    round: opts.round,
    responseData: res.data,
  });
  io.out(`published (${opts.kind}): ${pageUrl}`);
  return 0;
}

function parseAgreedBadge(raw: string | undefined): "New" | "Updated" | null {
  if (raw === "New" || raw === "Updated") return raw;
  return null;
}

function collectAgreedItemsFromArgs(args: ParsedCliArgs): PairAgreedItem[] {
  const titles = args.multi.get("item-title") ?? [];
  const details = args.multi.get("item-detail") ?? [];
  const badges = args.multi.get("item-badge") ?? [];
  const items: PairAgreedItem[] = [];
  for (let i = 0; i < titles.length; i += 1) {
    const title = titles[i];
    if (!title) continue;
    const detail = details[i];
    const badge = parseAgreedBadge(badges[i]);
    items.push({
      title,
      ...(detail ? { detail } : {}),
      ...(badge ? { badge } : {}),
    });
  }
  return items;
}

function mergeAgreedTask(
  existing: PairAgreedTask | undefined,
  args: ParsedCliArgs,
): PairAgreedTask | undefined {
  const title = args.flags.get("task-title");
  const summary = args.flags.get("task-summary");
  if (title) {
    return {
      title,
      ...(summary ? { summary } : {}),
    };
  }
  if (existing && summary) {
    return { ...existing, summary };
  }
  return existing;
}

async function loadExistingAgreed(
  io: ResolvedCliIo,
  sessionId: string,
): Promise<
  | {
      readonly ok: true;
      readonly task?: PairAgreedTask;
      readonly items: PairAgreedItem[];
    }
  | { readonly ok: false; readonly code: number }
> {
  const currentRes = await hubRequest({
    io,
    pathname: `/api/pair/sessions/${encodeURIComponent(sessionId)}`,
  });
  if (currentRes.status >= 400) {
    return {
      ok: false,
      code: await reportHubFailure(io, currentRes.status, currentRes.data),
    };
  }
  const parsed = SessionResponseSchema.parse(currentRes.data);
  return {
    ok: true,
    task: parsed.session.agreed?.task,
    items: parsed.session.agreed?.items ?? [],
  };
}

function hasAgreedUpdateInput(
  args: ParsedCliArgs,
  newItems: readonly PairAgreedItem[],
): boolean {
  return Boolean(
    args.flags.get("task-title") ||
    args.flags.get("task-summary") ||
    newItems.length > 0 ||
    args.booleans.has("replace"),
  );
}

export async function runAgreedCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const sessionId = args.flags.get("session") ?? args.positionals[0];
  const newItems = collectAgreedItemsFromArgs(args);
  const replace = args.booleans.has("replace");

  if (!sessionId || !hasAgreedUpdateInput(args, newItems)) {
    io.err(
      "Usage: pair agreed --session ID [--task-title TITLE] [--task-summary TEXT] [--item-title TITLE [--item-detail TEXT] [--item-badge New|Updated]] [--replace]",
    );
    return 1;
  }

  let existingTask: PairAgreedTask | undefined;
  let existingItems: PairAgreedItem[] = [];
  if (!replace) {
    const existing = await loadExistingAgreed(io, sessionId);
    if (!existing.ok) return existing.code;
    existingTask = existing.task;
    existingItems = existing.items;
  }

  const nextTask = mergeAgreedTask(existingTask, args);
  const nextItems = replace ? newItems : [...existingItems, ...newItems];
  const res = await hubRequest({
    io,
    pathname: `/api/pair/sessions/${encodeURIComponent(sessionId)}/agreed`,
    method: "POST",
    body: {
      ...(nextTask ? { task: nextTask } : {}),
      items: nextItems,
    },
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  io.out(`agreed updated: ${sessionId} (${nextItems.length} item(s))`);
  return 0;
}

export async function runProgressCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const sessionId = args.flags.get("session");
  const detail = args.flags.get("note") ?? args.flags.get("detail");
  if (!sessionId || !detail) {
    io.err(
      "Usage: pair progress --session ID --note TEXT [--page PAGE_ID] [--status running|done|queued]",
    );
    return 1;
  }
  const pageId = args.flags.get("page");
  const status = args.flags.get("status");
  const res = await hubRequest({
    io,
    pathname: `/api/pair/sessions/${encodeURIComponent(sessionId)}/progress`,
    method: "POST",
    body: {
      detail,
      ...(pageId ? { pageId } : {}),
      ...(status ? { status } : {}),
    },
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  io.out(`progress updated: ${sessionId}`);
  return 0;
}

export async function runProposeCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const sessionId = args.flags.get("session");
  const title = args.flags.get("title");
  const delivers = args.flags.get("delivers");
  if (!sessionId || !title || !delivers) {
    io.err(
      "Usage: pair propose --session ID --title TITLE --delivers TEXT [--step STEP ...] [--recommend here|sub-session|new-agent] [--plan-first]",
    );
    return 1;
  }
  const steps = args.multi.get("step") ?? [];
  const recommend = args.flags.get("recommend") ?? "here";
  const planItFirst = args.booleans.has("plan-first");
  const res = await hubRequest({
    io,
    pathname: `/api/pair/sessions/${encodeURIComponent(sessionId)}/proposals`,
    method: "POST",
    body: { title, delivers, steps, recommend, planItFirst },
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  io.out(`proposed: ${title}`);
  return 0;
}

const ThreadsResponseSchema = z.object({
  threads: z.array(ThreadSchema),
});

const FeedbackResponseSchema = z.object({
  feedback: z.array(FeedbackBatchSchema),
});

const FeedbackOutcomeSchema = z.enum(["updated", "answered", "acknowledged"]);

async function readSingleThread(options: {
  readonly io: ResolvedCliIo;
  readonly sessionId: string;
  readonly threadId: string;
  readonly asJson: boolean;
}): Promise<number> {
  const res = await hubRequest({
    io: options.io,
    pathname: `/api/targets/${encodeURIComponent(options.sessionId)}/threads`,
  });
  if (res.status >= 400) {
    return reportHubFailure(options.io, res.status, res.data);
  }
  const parsed = ThreadsResponseSchema.parse(res.data);
  const found = parsed.threads.find((t) => t.id === options.threadId);
  if (!found) {
    options.io.err(`Thread "${options.threadId}" not found.`);
    return 1;
  }
  if (options.asJson) {
    options.io.out(JSON.stringify({ thread: found }, null, 2));
    return 0;
  }
  printThreadSummary(options.io, found);
  return 0;
}

export async function runReadCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const sessionId = args.flags.get("session") ?? args.positionals[0];
  if (!sessionId) {
    io.err(
      "Usage: pair read --session ID [--thread THREAD_ID] [--all] [--json]",
    );
    return 1;
  }

  const sessionRes = await hubRequest({
    io,
    pathname: `/api/pair/sessions/${encodeURIComponent(sessionId)}`,
  });
  if (sessionRes.status >= 400) {
    return reportHubFailure(io, sessionRes.status, sessionRes.data);
  }

  const threadId = args.flags.get("thread");
  const asJson = args.booleans.has("json");
  if (threadId) {
    return readSingleThread({ io, sessionId, threadId, asJson });
  }

  const fbRes = await hubRequest({
    io,
    pathname: `/api/targets/${encodeURIComponent(sessionId)}/feedback`,
  });
  if (fbRes.status >= 400) {
    return reportHubFailure(io, fbRes.status, fbRes.data);
  }
  const thRes = await hubRequest({
    io,
    pathname: `/api/targets/${encodeURIComponent(sessionId)}/threads`,
  });
  if (thRes.status >= 400) {
    return reportHubFailure(io, thRes.status, thRes.data);
  }

  const allFeedback = FeedbackResponseSchema.parse(fbRes.data).feedback;
  const threads = ThreadsResponseSchema.parse(thRes.data).threads;
  const feedback = args.booleans.has("all")
    ? allFeedback
    : allFeedback.filter((batch) => !batch.repliedAt);

  return printReadOverview({ io, feedback, threads, asJson });
}

const REPLY_USAGE =
  "Usage: pair reply --session ID (--thread THREAD_ID (--text TEXT | --html HTML | --tsx TSX | --tsx-file PATH | --ack) | --feedback BATCH_ID [--outcome updated|answered|acknowledged] [--summary TEXT | --text TEXT])";

function resolveReplyTsx(args: ParsedCliArgs, cwd: string): string | undefined {
  const tsxFile = args.flags.get("tsx-file");
  if (tsxFile) {
    return readFileSync(path.resolve(cwd, tsxFile), "utf8");
  }
  return args.flags.get("tsx");
}

async function runThreadReply(
  sessionId: string,
  threadId: string,
  options: { readonly args: ParsedCliArgs; readonly io: ResolvedCliIo },
): Promise<number> {
  const { args, io } = options;
  const text = args.flags.get("text");
  const html = args.flags.get("html");
  const tsx = resolveReplyTsx(args, io.cwd);
  const ack = args.booleans.has("ack");
  if (!text && !html && !tsx && !ack) {
    io.err(REPLY_USAGE);
    return 1;
  }
  const res = await hubRequest({
    io,
    pathname: `/api/targets/${encodeURIComponent(sessionId)}/threads/${encodeURIComponent(threadId)}/messages`,
    method: "POST",
    body: {
      author: "agent",
      ...(text ? { text } : {}),
      ...(html ? { html } : {}),
      ...(tsx ? { tsx } : {}),
      ...(ack ? { ack: true } : {}),
    },
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  io.out(`replied: ${sessionId}/${threadId}`);
  return 0;
}

async function runFeedbackReply(
  sessionId: string,
  feedbackId: string,
  options: { readonly args: ParsedCliArgs; readonly io: ResolvedCliIo },
): Promise<number> {
  const { args, io } = options;
  const rawOutcome = args.flags.get("outcome") ?? "acknowledged";
  const parsedOutcome = FeedbackOutcomeSchema.safeParse(rawOutcome);
  if (!parsedOutcome.success) {
    io.err(
      `Invalid --outcome "${rawOutcome}". Expected "updated", "answered", or "acknowledged".`,
    );
    return 1;
  }
  const summary = args.flags.get("summary");
  const text = args.flags.get("text");
  const res = await hubRequest({
    io,
    pathname: `/api/targets/${encodeURIComponent(sessionId)}/feedback/${encodeURIComponent(feedbackId)}/reply`,
    method: "POST",
    body: {
      outcome: parsedOutcome.data,
      ...(summary ? { summary } : {}),
      ...(text ? { text } : {}),
    },
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  io.out(
    `replied feedback (${parsedOutcome.data}): ${sessionId}/${feedbackId}`,
  );
  return 0;
}

export async function runReplyCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const sessionId = args.flags.get("session");
  const threadId = args.flags.get("thread");
  const feedbackId = args.flags.get("feedback");
  if (!sessionId || (threadId && feedbackId) || (!threadId && !feedbackId)) {
    io.err(REPLY_USAGE);
    return 1;
  }
  if (feedbackId) {
    return runFeedbackReply(sessionId, feedbackId, { args, io });
  }
  return runThreadReply(sessionId, threadId ?? "", { args, io });
}

const PlanResponseSchema = z.object({
  handoffPrompt: z.string(),
});

export async function runPlanCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const sessionId = args.flags.get("session") ?? args.positionals[0];
  if (!sessionId) {
    io.err("Usage: pair plan --session ID [--json]");
    return 1;
  }
  const res = await hubRequest({
    io,
    pathname: `/api/pair/sessions/${encodeURIComponent(sessionId)}/plan`,
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  if (args.booleans.has("json")) {
    io.out(JSON.stringify(res.data, null, 2));
    return 0;
  }
  const parsed = PlanResponseSchema.parse(res.data);
  io.out(parsed.handoffPrompt);
  return 0;
}

const SearchResponseSchema = z.object({
  hits: z.array(
    z.object({
      document: z.object({
        title: z.string(),
        href: z.string(),
        namespace: z.string(),
      }),
      snippet: z.string(),
    }),
  ),
});

export async function runSearchCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const query = args.positionals.join(" ").trim();
  const params = new URLSearchParams();
  if (query.length > 0) params.set("q", query);
  const namespace = args.flags.get("namespace");
  if (namespace) params.set("namespace", namespace);
  const limit = args.flags.get("limit");
  if (limit) params.set("limit", limit);
  const res = await hubRequest({
    io,
    pathname: `/api/search?${params.toString()}`,
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  if (args.booleans.has("json")) {
    io.out(JSON.stringify(res.data, null, 2));
    return 0;
  }
  const parsed = SearchResponseSchema.parse(res.data);
  if (parsed.hits.length === 0) {
    io.out("No matches.");
    return 0;
  }
  for (const hit of parsed.hits) {
    io.out(
      `${hit.document.title} (${hit.document.namespace}) ${hit.document.href}`,
    );
  }
  return 0;
}
