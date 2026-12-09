import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  resolveConfigDir,
  resolveHubHost,
  resolveHubPort,
  resolveStateDir,
} from "@pair/server";
import { z } from "zod";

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
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq > 2) {
        const key = token.slice(2, eq);
        const val = token.slice(eq + 1);
        flags.set(key, val);
        appendMultiFlag(multi, key, val);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags.set(key, next);
          appendMultiFlag(multi, key, next);
          i += 1;
        } else {
          booleans.add(key);
        }
      }
      continue;
    }
    positionals.push(token);
  }

  return { positionals, flags, booleans, multi, passthrough };
}

export function resolveHubBaseUrl(env: NodeJS.ProcessEnv): string {
  const explicit = env.PAIR_HUB_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const host = resolveHubHost(env).bindHost;
  const port = resolveHubPort(env);
  return `http://${host}:${port}`;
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
  const host = resolveHubHost(options.env);
  const port = resolveHubPort(options.env);
  const stateDir = resolveStateDir(options.env);
  const configDir = resolveConfigDir(options.env);
  const wake = options.env.PAIR_WAKE?.trim() || "live";
  return [
    `hub host: ${host.bindHost}`,
    `hub port: ${port} (${options.portStatus})`,
    `state dir: ${stateDir}`,
    `config dir: ${configDir}`,
    `wake: ${wake}`,
    `codex rules: ${options.codexStatus}`,
  ];
}

const HubErrorSchema = z.object({ error: z.string() });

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
  const res = await options.io.fetchImpl(`${base}${options.pathname}`, init);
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
  }),
  href: z.string().optional(),
  liveness: z.string().optional(),
});

export async function runStartCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const title = args.flags.get("title") ?? args.positionals[0];
  if (!title) {
    io.err(
      "Usage: pair start --title TITLE [--id ID] [--phase iterate|plan|build]",
    );
    return 1;
  }
  const id = args.flags.get("id");
  const namespace = args.flags.get("namespace");
  const phase = args.flags.get("phase");
  const res = await hubRequest({
    io,
    pathname: "/api/pair/sessions",
    method: "POST",
    body: {
      title,
      ...(id ? { id } : {}),
      ...(namespace ? { namespace } : {}),
      ...(phase ? { phase } : {}),
    },
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  const parsed = SessionResponseSchema.parse(res.data);
  const base = resolveHubBaseUrl(io.env);
  const href = parsed.href ?? `/s/${parsed.session.id}/agreed`;
  io.out(`session: ${parsed.session.id}`);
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

function resolvePublishContent(
  args: ParsedCliArgs,
  cwd: string,
): string | null {
  const filePath = args.flags.get("file");
  if (filePath) {
    return readFileSync(path.resolve(cwd, filePath), "utf8");
  }
  const inlineHtml = args.flags.get("html");
  return inlineHtml ?? null;
}

function parseOptionalRound(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export async function runPublishCommand(
  args: ParsedCliArgs,
  io: ResolvedCliIo,
): Promise<number> {
  const sessionId = args.flags.get("session");
  const pageId = args.flags.get("page");
  const title = args.flags.get("title") ?? pageId;
  const content = resolvePublishContent(args, io.cwd);
  if (!sessionId || !pageId || !title || content === null) {
    io.err(
      "Usage: pair publish --session ID --page PAGE_ID --title TITLE (--file PATH | --html HTML)",
    );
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
      content,
      status,
      ...(round === undefined ? {} : { round }),
    },
  });
  if (res.status >= 400) return reportHubFailure(io, res.status, res.data);
  io.out(`published: ${sessionId}/p/${pageId}`);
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
