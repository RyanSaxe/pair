import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { getAncestorPids, getErrorCode, isProcessAlive } from "./process.ts";
import {
  ProviderListResponseSchema,
  ProviderRegisterResponseSchema,
  tryWakeProvider,
} from "./provider.ts";
import { RegisteredAgentSchema } from "./types.ts";
import type { AgentIdentity, RegisteredAgent } from "./types.ts";

const execFileAsync = promisify(execFile);
const AGENT_NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}-]{0,63}$/u;

function canonicalAgentId(identity: AgentIdentity): string {
  const prefix = `${identity.cli}:`;
  return identity.id.startsWith(prefix)
    ? identity.id
    : `${prefix}${identity.id}`;
}

export interface StateDirOptions {
  readonly stateDir?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface RegistryOptions extends StateDirOptions {
  readonly isPidAlive?: (pid: number) => boolean;
  readonly configDir?: string;
  readonly provider?: readonly string[] | null;
  readonly timeoutMs?: number;
}

export interface FindAgentByAncestorPidsOptions extends RegistryOptions {
  readonly fallbackDefaultDir?: boolean;
  readonly cwd?: string;
}

export interface RegisterAgentOptions extends RegistryOptions {
  readonly identity: AgentIdentity;
  readonly name?: string;
  readonly directory?: string;
  readonly branch?: string | null;
  readonly pid?: number;
}

export function resolveStateDir(options?: StateDirOptions): string {
  const explicit = options?.stateDir?.trim();
  if (explicit) return path.resolve(explicit);
  const env = options?.env ?? process.env;
  const envState = env.PAIR_STATE_DIR?.trim();
  if (envState) return path.resolve(envState);
  const xdgState = env.XDG_STATE_HOME?.trim();
  if (xdgState) return path.join(path.resolve(xdgState), "pair");
  return path.join(os.homedir(), ".local", "state", "pair");
}

export function resolveAgentsDir(options?: StateDirOptions): string {
  return path.join(resolveStateDir(options), "agents");
}

export function validateAgentName(name: string): void {
  if (!AGENT_NAME_PATTERN.test(name)) {
    throw new Error(
      `Invalid agent name "${name}": must be 1-64 letters, digits, or hyphens starting with a letter or digit.`,
    );
  }
}

function agentFileName(id: string): string {
  const safe = id.replace(/[^a-zA-Z0-9._-]/g, "-");
  return `${safe}.json`;
}

function defaultAgentName(
  directory: string,
  id: string,
  taken: ReadonlySet<string>,
): string {
  const rawBase = path
    .basename(directory)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]/gu, "-")
    .replace(/^-+|-+$/g, "");
  const base = rawBase || "agent";
  const digest = crypto.createHash("sha256").update(id).digest();
  const seed = digest[0] ?? 0;
  for (let step = 0; step < 256; step += 1) {
    const suffix = ((seed + step) % 256).toString(16).padStart(2, "0");
    const candidate = `${base}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${seed.toString(16).padStart(2, "0")}`;
}

async function writeJsonAtomic(
  filePath: string,
  value: unknown,
): Promise<void> {
  const dir = path.dirname(filePath);
  const tempName = `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  const tempPath = path.join(dir, tempName);
  await fs.writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await fs.rename(tempPath, filePath);
}

async function readAgentFiles(dir: string): Promise<string[]> {
  try {
    const names = await fs.readdir(dir);
    return names.filter((name) => name.endsWith(".json"));
  } catch (err) {
    if (getErrorCode(err) === "ENOENT") return [];
    throw err;
  }
}

const LegacyAgentTargetSchema = z.object({
  harness: z.string().min(1).optional(),
  socket: z.string().optional(),
  token: z.string().optional(),
  session: z.string().optional(),
  sessionId: z.string().optional(),
  id: z.string().optional(),
  thread: z.string().optional(),
  threadId: z.string().optional(),
  conversation: z.string().optional(),
  conversationId: z.string().optional(),
  url: z.string().optional(),
  address: z.string().optional(),
  agentapi: z.string().optional(),
  port: z.number().int().positive().optional(),
  sdk: z.string().optional(),
  subagent: z.string().optional(),
});

const LegacyRegisteredAgentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  cli: z.string().min(1).optional(),
  directory: z.string().min(1),
  branch: z.string().nullable().optional(),
  pid: z.number().int().positive(),
  target: LegacyAgentTargetSchema,
  registeredAt: z.string().datetime(),
});

function normalizeLegacyIdentity(
  cli: string,
  rest: {
    readonly id: string;
    readonly pid: number;
    readonly directory: string;
  },
  target: z.infer<typeof LegacyAgentTargetSchema>,
): Record<string, unknown> {
  const { harness: _h, session, thread, conversation, ...fields } = target;
  const bareId = rest.id.startsWith(`${cli}:`)
    ? rest.id.slice(cli.length + 1)
    : rest.id;
  const sessionId = fields.sessionId ?? session;
  const threadId = fields.threadId ?? thread;
  const conversationId = fields.conversationId ?? conversation;
  const id =
    [fields.id, sessionId, threadId, conversationId, bareId].find(Boolean) ??
    rest.id;
  return {
    ...fields,
    cli,
    id,
    sessionId,
    threadId,
    conversationId,
    pid: rest.pid,
    cwd: rest.directory,
  };
}

function parseLegacyAgentRecord(raw: unknown): RegisteredAgent | null {
  const legacy = LegacyRegisteredAgentSchema.safeParse(raw);
  if (!legacy.success) return null;
  const { target, ...rest } = legacy.data;
  const cli = rest.cli ?? target.harness;
  if (!cli) return null;
  const normalized = RegisteredAgentSchema.safeParse({
    ...rest,
    cli,
    branch: rest.branch ?? null,
    identity: normalizeLegacyIdentity(cli, rest, target),
  });
  return normalized.success ? normalized.data : null;
}

async function parseAgentFile(
  filePath: string,
): Promise<RegisteredAgent | null> {
  try {
    const raw: unknown = JSON.parse(await fs.readFile(filePath, "utf8"));
    const parsed = RegisteredAgentSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
    return parseLegacyAgentRecord(raw);
  } catch {
    return null;
  }
}

async function scanAgentsDirReadOnly(
  dir: string,
  checkPid: (pid: number) => boolean,
): Promise<RegisteredAgent[]> {
  const files = await readAgentFiles(dir);
  const alive: RegisteredAgent[] = [];
  for (const name of files) {
    const entry = await parseAgentFile(path.join(dir, name));
    if (!entry) continue;
    if (checkPid(entry.pid)) {
      alive.push(entry);
    }
  }
  return alive;
}

function resolveDefaultAgentsDir(env?: NodeJS.ProcessEnv): string {
  const baseEnv = env ?? process.env;
  return resolveAgentsDir({
    env: { ...baseEnv, PAIR_STATE_DIR: undefined },
  });
}

async function tryProviderListAgents(
  options?: RegistryOptions,
): Promise<RegisteredAgent[] | null> {
  const res = await tryWakeProvider({
    verb: "list",
    schema: ProviderListResponseSchema,
    payload: { stateDir: resolveStateDir(options) },
    configDir: options?.configDir,
    provider: options?.provider,
    env: options?.env,
    timeoutMs: options?.timeoutMs,
  });
  return res ? res.agents : null;
}

export async function listAgents(
  options?: RegistryOptions,
): Promise<RegisteredAgent[]> {
  const fromProvider = await tryProviderListAgents(options);
  if (fromProvider !== null) return fromProvider;

  const dir = resolveAgentsDir(options);
  const checkPid = options?.isPidAlive ?? isProcessAlive;
  const files = await readAgentFiles(dir);
  const alive: RegisteredAgent[] = [];

  for (const name of files) {
    const filePath = path.join(dir, name);
    const entry = await parseAgentFile(filePath);
    if (!entry) continue;
    if (checkPid(entry.pid)) {
      alive.push(entry);
    } else {
      await fs.rm(filePath, { force: true });
    }
  }

  return alive.toSorted((a, b) => b.registeredAt.localeCompare(a.registeredAt));
}

export async function findAgent(
  query: string,
  options?: RegistryOptions,
): Promise<RegisteredAgent | null> {
  const running = await listAgents(options);
  return matchAgent(running, query);
}

export async function findAgentInDefaultDirReadOnly(
  query: string,
  options?: RegistryOptions,
): Promise<RegisteredAgent | null> {
  const primaryDir = resolveAgentsDir(options);
  const defaultDir = resolveDefaultAgentsDir(options?.env);
  if (path.resolve(defaultDir) === path.resolve(primaryDir)) return null;
  const checkPid = options?.isPidAlive ?? isProcessAlive;
  const entries = await scanAgentsDirReadOnly(defaultDir, checkPid);
  return matchAgent(entries, query);
}

export async function findAgentByAncestorPids(
  pids: readonly number[],
  options?: FindAgentByAncestorPidsOptions,
): Promise<RegisteredAgent | null> {
  const pidOrder = buildPidOrderMap(pids);
  if (pidOrder.size === 0) return null;

  const opts = options ?? {};
  const checkPid = opts.isPidAlive ?? isProcessAlive;
  const targetCwd = resolveTargetCwd(opts.cwd);
  const primaryDir = resolveAgentsDir(opts);
  const primaryEntries =
    (await tryProviderListAgents(opts)) ??
    (await scanAgentsDirReadOnly(primaryDir, checkPid));
  const defaultDir = resolveDefaultAgentsDir(opts.env);
  const scanFallback =
    opts.fallbackDefaultDir !== false &&
    path.resolve(defaultDir) !== path.resolve(primaryDir);
  const fallbackEntries = scanFallback
    ? await scanAgentsDirReadOnly(defaultDir, checkPid)
    : [];
  return pickNearestAncestorMatch(
    [...primaryEntries, ...fallbackEntries],
    pidOrder,
    targetCwd,
  );
}

function resolveRegistrationName(input: {
  readonly requested?: string;
  readonly existing?: RegisteredAgent;
  readonly others: readonly RegisteredAgent[];
  readonly directory: string;
  readonly id: string;
}): string {
  if (input.requested !== undefined) {
    validateAgentName(input.requested);
    const conflict = input.others.find(
      (entry) => entry.name === input.requested,
    );
    if (conflict) {
      throw new Error(
        `Agent name "${input.requested}" is already in use by ${conflict.id}.`,
      );
    }
    return input.requested;
  }
  if (input.existing) return input.existing.name;
  const taken = new Set(input.others.map((entry) => entry.name));
  return defaultAgentName(input.directory, input.id, taken);
}

function stripGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith("GIT_")) {
      clean[key] = value;
    }
  }
  if (!clean.PATH && process.env.PATH) {
    clean.PATH = process.env.PATH;
  }
  return clean;
}

async function detectGitBranch(
  directory: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const execOpts = {
    cwd: directory,
    env: stripGitEnv(env),
    timeout: 2000,
  };
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", directory, "rev-parse", "--abbrev-ref", "HEAD"],
      execOpts,
    );
    const branch = stdout.trim();
    if (branch && branch !== "HEAD") return branch;
    return null;
  } catch {
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["-C", directory, "symbolic-ref", "--short", "HEAD"],
        execOpts,
      );
      const unborn = stdout.trim();
      return unborn || null;
    } catch {
      return null;
    }
  }
}

export function extractLiveSocketPid(
  socketPath: string | undefined,
  checkPid: (pid: number) => boolean = isProcessAlive,
): number | undefined {
  if (!socketPath) return undefined;
  const match = /(?:^|[\\/])(\d+)\.sock$/i.exec(socketPath.trim());
  if (!match?.[1]) return undefined;
  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 && checkPid(parsed)
    ? parsed
    : undefined;
}

function parseEnvAgentPid(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.PAIR_AGENT_PID?.trim();
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function resolveDefaultAgentPid(options: RegisterAgentOptions): number {
  const checkPid = options.isPidAlive ?? isProcessAlive;
  const explicit =
    options.pid ??
    options.identity.pid ??
    extractLiveSocketPid(options.identity.socket, checkPid) ??
    parseEnvAgentPid(options.env ?? process.env);
  if (explicit !== undefined) return explicit;
  if (process.ppid > 0 && checkPid(process.ppid)) return process.ppid;
  return getAncestorPids(process.pid).find((p) => checkPid(p)) ?? process.pid;
}

export async function registerAgent(
  options: RegisterAgentOptions,
): Promise<RegisteredAgent> {
  const directory = path.resolve(
    options.directory ?? options.identity.cwd ?? process.cwd(),
  );
  const pid = resolveDefaultAgentPid(options);
  const fromProvider = await tryWakeProvider({
    verb: "register",
    schema: ProviderRegisterResponseSchema,
    payload: {
      stateDir: resolveStateDir(options),
      identity: options.identity,
      directory,
      pid,
      ...(options.name === undefined ? {} : { name: options.name }),
      ...(options.branch === undefined ? {} : { branch: options.branch }),
    },
    configDir: options.configDir,
    provider: options.provider,
    env: options.env,
    timeoutMs: options.timeoutMs,
  });
  if (fromProvider !== null) return fromProvider.agent;

  const id = canonicalAgentId(options.identity);
  const running = await listAgents({ ...options, provider: null });
  const others = running.filter((entry) => entry.id !== id);
  const existing = running.find((entry) => entry.id === id);
  const resolvedName = resolveRegistrationName({
    requested: options.name,
    existing,
    others,
    directory,
    id,
  });
  const explicitBranch = options.branch?.trim();
  const branch = explicitBranch
    ? explicitBranch
    : await detectGitBranch(directory, options.env ?? process.env);

  const entry = RegisteredAgentSchema.parse({
    id,
    name: resolvedName,
    cli: options.identity.cli,
    directory,
    branch,
    pid,
    identity: options.identity,
    registeredAt: new Date().toISOString(),
  });

  const dir = resolveAgentsDir(options);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await writeJsonAtomic(path.join(dir, agentFileName(id)), entry);
  return entry;
}

export async function unregisterAgent(
  idOrName: string,
  options?: StateDirOptions,
): Promise<boolean> {
  const trimmed = idOrName.trim();
  if (!trimmed) return false;
  const dir = resolveAgentsDir(options);
  const files = await readAgentFiles(dir);

  for (const name of files) {
    const filePath = path.join(dir, name);
    const entry = await parseAgentFile(filePath);
    if (!entry) continue;
    if (entry.id === trimmed || entry.name === trimmed) {
      await fs.rm(filePath, { force: true });
      return true;
    }
  }

  return false;
}

interface DirectoryMatchScore {
  readonly dirRank: 0 | 1 | 2;
  readonly dirDistance: number;
}

interface AncestorMatchCandidate {
  readonly entry: RegisteredAgent;
  readonly pidRank: number;
  readonly dirRank: 0 | 1 | 2;
  readonly dirDistance: number;
}

function canonicalizeDir(dir: string): string {
  const resolved = path.resolve(dir);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function containedDepth(parent: string, child: string): number | null {
  const rel = path.relative(parent, child);
  if (
    !rel ||
    rel === ".." ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel)
  ) {
    return null;
  }
  return rel.split(path.sep).length;
}

function scoreDirectoryMatch(
  entryDir: string,
  targetCwd: string | null,
): DirectoryMatchScore {
  if (targetCwd === null) {
    return { dirRank: 0, dirDistance: 0 };
  }
  const canonicalEntry = canonicalizeDir(entryDir);
  if (canonicalEntry === targetCwd) {
    return { dirRank: 0, dirDistance: 0 };
  }
  const distance =
    containedDepth(canonicalEntry, targetCwd) ??
    containedDepth(targetCwd, canonicalEntry);
  if (distance !== null) {
    return { dirRank: 1, dirDistance: distance };
  }
  return { dirRank: 2, dirDistance: Number.POSITIVE_INFINITY };
}

function isBetterAncestorCandidate(
  candidate: AncestorMatchCandidate,
  currentBest: AncestorMatchCandidate | null,
): boolean {
  if (!currentBest) return true;
  if (candidate.pidRank !== currentBest.pidRank) {
    return candidate.pidRank < currentBest.pidRank;
  }
  if (candidate.dirRank !== currentBest.dirRank) {
    return candidate.dirRank < currentBest.dirRank;
  }
  if (candidate.dirDistance !== currentBest.dirDistance) {
    return candidate.dirDistance < currentBest.dirDistance;
  }
  return (
    candidate.entry.registeredAt.localeCompare(currentBest.entry.registeredAt) >
    0
  );
}

function buildPidOrderMap(pids: readonly number[]): Map<number, number> {
  const order = new Map<number, number>();
  for (const pid of pids) {
    if (Number.isInteger(pid) && pid > 0 && !order.has(pid)) {
      order.set(pid, order.size);
    }
  }
  return order;
}

function resolveTargetCwd(cwd?: string): string | null {
  const trimmed = cwd?.trim();
  return trimmed ? canonicalizeDir(trimmed) : null;
}

function pickNearestAncestorMatch(
  entries: readonly RegisteredAgent[],
  pidOrder: ReadonlyMap<number, number>,
  targetCwd: string | null,
): RegisteredAgent | null {
  let best: AncestorMatchCandidate | null = null;
  for (const entry of entries) {
    const pidRank = pidOrder.get(entry.pid);
    if (pidRank === undefined) continue;
    const { dirRank, dirDistance } = scoreDirectoryMatch(
      entry.directory,
      targetCwd,
    );
    const candidate: AncestorMatchCandidate = {
      entry,
      pidRank,
      dirRank,
      dirDistance,
    };
    if (isBetterAncestorCandidate(candidate, best)) {
      best = candidate;
    }
  }
  return best?.entry ?? null;
}

export function matchAgent(
  entries: readonly RegisteredAgent[],
  query: string,
): RegisteredAgent | null {
  const trimmed = query.trim();
  if (!trimmed) return null;

  const exactById = entries.find((entry) => entry.id === trimmed);
  if (exactById) return exactById;

  const exactByName = entries.find((entry) => entry.name === trimmed);
  if (exactByName) return exactByName;

  const prefixMatches = entries.filter((entry) => {
    const colon = entry.id.indexOf(":");
    const sessionPart = colon >= 0 ? entry.id.slice(colon + 1) : "";
    return (
      entry.id.startsWith(trimmed) ||
      entry.name.startsWith(trimmed) ||
      sessionPart.startsWith(trimmed)
    );
  });

  if (prefixMatches.length > 1) {
    const summary = prefixMatches
      .map((entry) => `${entry.name} (${entry.id})`)
      .join(", ");
    throw new Error(
      `Ambiguous agent reference "${trimmed}" matches ${prefixMatches.length} agents: ${summary}.`,
    );
  }

  return prefixMatches[0] ?? null;
}
