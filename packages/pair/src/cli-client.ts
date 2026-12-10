import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import type { AgentLease } from "@pair/protocol";
import {
  DEFAULT_HUB_HOST,
  resolveConfigDir,
  resolveHubPort,
  resolveStateDir,
} from "@pair/server";
import { detectCurrentAgent } from "@pair/wake";
import { z } from "zod";
import type { PairAgreedItem, PairAgreedTask } from "./session-types.ts";

const DEFAULT_LEASE_TTL_MS = 30 * 60_000;

const BOOLEAN_FLAGS = new Set([
  "json",
  "check",
  "ack",
  "plan-first",
  "help",
  "offline",
  "replace",
  "all",
]);

export interface PairCliIo {
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly fetchImpl?: typeof fetch;
  readonly isPidAlive?: (pid: number) => boolean;
}

export interface ResolvedCliIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly fetchImpl: typeof fetch;
  readonly isPidAlive?: (pid: number) => boolean;
}

export interface ParsedCliArgs {
  readonly positionals: readonly string[];
  readonly flags: ReadonlyMap<string, string>;
  readonly booleans: ReadonlySet<string>;
  readonly multi: ReadonlyMap<string, readonly string[]>;
  readonly passthrough: readonly string[];
}

export interface EffectiveHubHost {
  readonly bindHost: string;
  readonly connectHost: string;
  readonly publicHost?: string;
}

function defaultStdout(line: string): void {
  process.stdout.write(`${line}\n`);
}

function defaultStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}

export function resolveCliIo(io: PairCliIo = {}): ResolvedCliIo {
  return {
    out: io.stdout ?? defaultStdout,
    err: io.stderr ?? defaultStderr,
    env: io.env ?? process.env,
    cwd: io.cwd ?? process.cwd(),
    fetchImpl: io.fetchImpl ?? globalThis.fetch,
    isPidAlive: io.isPidAlive,
  };
}

function appendMultiFlag(
  multi: Map<string, string[]>,
  key: string,
  value: string,
): void {
  const list = multi.get(key);
  if (list) {
    list.push(value);
  } else {
    multi.set(key, [value]);
  }
}

function parseLongFlag(options: {
  readonly token: string;
  readonly next: string | undefined;
  readonly flags: Map<string, string>;
  readonly booleans: Set<string>;
  readonly multi: Map<string, string[]>;
}): boolean {
  const { token, next, flags, booleans, multi } = options;
  const eq = token.indexOf("=");
  if (eq > 2) {
    const key = token.slice(2, eq);
    const val = token.slice(eq + 1);
    flags.set(key, val);
    appendMultiFlag(multi, key, val);
    return false;
  }
  const key = token.slice(2);
  if (BOOLEAN_FLAGS.has(key)) {
    booleans.add(key);
    return false;
  }
  if (next !== undefined && !next.startsWith("--") && next !== "-h") {
    flags.set(key, next);
    appendMultiFlag(multi, key, next);
    return true;
  }
  booleans.add(key);
  return false;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string>();
  const booleans = new Set<string>();
  const multi = new Map<string, string[]>();
  const passthrough: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token === "--") {
      passthrough.push(...argv.slice(i + 1));
      break;
    }
    if (token === "-h") {
      booleans.add("help");
      continue;
    }
    if (token.startsWith("--")) {
      const consumedNext = parseLongFlag({
        token,
        next: argv[i + 1],
        flags,
        booleans,
        multi,
      });
      if (consumedNext) i += 1;
      continue;
    }
    positionals.push(token);
  }

  return { positionals, flags, booleans, multi, passthrough };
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

function reportHubFailure(
  io: ResolvedCliIo,
  status: number,
  data: unknown,
): number {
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
      "Usage: pair start --title TITLE [--id ID] [--phase iterate|plan|build] [--offline]",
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

function parseOptionalRound(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function resolvePublishKind(
  flagKind: string | undefined,
  inferredKind: "html" | "tsx",
): "html" | "tsx" | null {
  if (!flagKind) return inferredKind;
  if (flagKind === "html" || flagKind === "tsx") return flagKind;
  return null;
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
      "Usage: pair publish --session ID --page PAGE_ID --title TITLE (--file PATH | --html HTML | --tsx TSX) [--kind html|tsx] [--round N]",
    );
    return 1;
  }
  const kind = resolvePublishKind(args.flags.get("kind"), source.inferredKind);
  if (!kind) {
    io.err('Invalid --kind value. Expected "html" or "tsx".');
    return 1;
  }
  const status = args.flags.get("status") ?? "published";
  const round = parseOptionalRound(args.flags.get("round"));
  const res = await hubRequest({
    io,
    pathname: `/api/pair/sessions/${encodeURIComponent(sessionId)}/pages`,
    method: "POST",
    body: {
      id: pageId,
      title,
      kind,
      content: source.content,
      status,
      ...(round === undefined ? {} : { round }),
    },
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  io.out(`published (${kind}): ${sessionId}/p/${pageId}`);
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
      code: reportHubFailure(io, currentRes.status, currentRes.data),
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
      "Usage: pair propose --session ID --title TITLE --delivers TEXT [--step STEP ...] [--plan-first]",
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

const ThreadMessageSummarySchema = z.object({
  id: z.string(),
  author: z.string(),
  text: z.string().optional(),
  html: z.string().optional(),
  ack: z.boolean().optional(),
  createdAt: z.string(),
});

const ThreadSummarySchema = z.object({
  id: z.string(),
  state: z.string(),
  messages: z.array(ThreadMessageSummarySchema),
});

const ThreadsResponseSchema = z.object({
  threads: z.array(ThreadSummarySchema),
});

const FeedbackSummarySchema = z.object({
  id: z.string(),
  revision: z.number(),
  phase: z.string(),
  intent: z.string(),
  summary: z.string().optional(),
  repliedAt: z.string().optional(),
  items: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      label: z.string().optional(),
      text: z.string().optional(),
    }),
  ),
});

const FeedbackResponseSchema = z.object({
  feedback: z.array(FeedbackSummarySchema),
});

function printThreadSummary(
  io: ResolvedCliIo,
  thread: z.output<typeof ThreadSummarySchema>,
): void {
  io.out(`thread ${thread.id} [${thread.state}]`);
  for (const msg of thread.messages) {
    const body = msg.text ?? (msg.html ? "(html)" : "(ack)");
    io.out(`  ${msg.author}: ${body}`);
  }
}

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

function printReadOverview(options: {
  readonly io: ResolvedCliIo;
  readonly feedback: readonly z.output<typeof FeedbackSummarySchema>[];
  readonly threads: readonly z.output<typeof ThreadSummarySchema>[];
  readonly asJson: boolean;
}): number {
  const { io, feedback, threads, asJson } = options;
  if (asJson) {
    io.out(JSON.stringify({ feedback, threads }, null, 2));
    return 0;
  }
  if (feedback.length === 0 && threads.length === 0) {
    io.out("No pending feedback or threads.");
    return 0;
  }
  for (const batch of feedback) {
    const label = batch.summary ?? `${batch.items.length} item(s)`;
    io.out(
      `feedback ${batch.id} [r${batch.revision} ${batch.intent}] ${label}`,
    );
  }
  for (const thread of threads) {
    printThreadSummary(io, thread);
  }
  return 0;
}

export async function runReadCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const sessionId = args.flags.get("session") ?? args.positionals[0];
  if (!sessionId) {
    io.err("Usage: pair read --session ID [--thread THREAD_ID] [--json]");
    return 1;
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

export async function runReplyCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const sessionId = args.flags.get("session");
  const threadId = args.flags.get("thread");
  const text = args.flags.get("text");
  const html = args.flags.get("html");
  const ack = args.booleans.has("ack");
  if (!sessionId || !threadId || (!text && !html && !ack)) {
    io.err(
      "Usage: pair reply --session ID --thread THREAD_ID (--text TEXT | --html HTML | --ack)",
    );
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
      ...(ack ? { ack: true } : {}),
    },
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  io.out(`replied: ${sessionId}/${threadId}`);
  return 0;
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
