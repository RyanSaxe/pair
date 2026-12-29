import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  extractLiveSocketPid,
  findCliAncestorPid,
  getAncestorPids,
  getErrorCode,
  isProcessAlive,
  parsePositivePid,
  resolveRealPath,
} from "./process.ts";
import {
  ProviderListResponseSchema,
  ProviderRegisterResponseSchema,
  tryWakeProvider,
} from "./provider.ts";
import { RegisteredAgentSchema } from "./types.ts";
import type { AgentIdentity, RegisteredAgent } from "./types.ts";

const execFileAsync = promisify(execFile);
const AGENT_NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}-]{0,63}$/u;

export function canonicalAgentId(
  identity: Pick<AgentIdentity, "cli" | "id">,
): string {
  const prefix = `${identity.cli}:`;
  return identity.id.startsWith(prefix)
    ? identity.id
    : `${prefix}${identity.id}`;
}

export function agentFileName(id: string): string {
  return `${id.replace(/[^a-zA-Z0-9._-]/g, "-")}.json`;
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
  return xdgState
    ? path.join(path.resolve(xdgState), "pair")
    : path.join(os.homedir(), ".local", "state", "pair");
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

function defaultAgentName(
  directory: string,
  id: string,
  taken: ReadonlySet<string>,
): string {
  const base =
    path
      .basename(directory)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}-]/gu, "-")
      .replace(/^-+|-+$/g, "") || "agent";
  const seed = crypto.createHash("sha256").update(id).digest()[0] ?? 0;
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
  const tempPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );
  await fs.writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await fs.rename(tempPath, filePath);
}

async function readAgentFiles(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir)).filter((name) => name.endsWith(".json"));
  } catch (err) {
    if (getErrorCode(err) === "ENOENT") return [];
    throw err;
  }
}

async function parseAgentFile(
  filePath: string,
): Promise<RegisteredAgent | null> {
  try {
    const raw: unknown = JSON.parse(await fs.readFile(filePath, "utf8"));
    const parsed = RegisteredAgentSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function scanAgentsDir(
  dir: string,
  checkPid: (pid: number) => boolean,
  pruneDead = false,
): Promise<RegisteredAgent[]> {
  const files = await readAgentFiles(dir);
  const alive: RegisteredAgent[] = [];
  for (const name of files) {
    const filePath = path.join(dir, name);
    const entry = await parseAgentFile(filePath);
    if (!entry) continue;
    if (checkPid(entry.pid)) alive.push(entry);
    else if (pruneDead) await fs.rm(filePath, { force: true });
  }
  return alive;
}

function resolveDefaultAgentsDir(env?: NodeJS.ProcessEnv): string {
  return resolveAgentsDir({
    env: { ...(env ?? process.env), PAIR_STATE_DIR: undefined },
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
  const alive = await scanAgentsDir(
    resolveAgentsDir(options),
    options?.isPidAlive ?? isProcessAlive,
    true,
  );
  return alive.toSorted((a, b) => b.registeredAt.localeCompare(a.registeredAt));
}

export async function findAgent(
  query: string,
  options?: RegistryOptions,
): Promise<RegisteredAgent | null> {
  return matchAgent(await listAgents(options), query);
}

export async function findAgentInDefaultDirReadOnly(
  query: string,
  options?: RegistryOptions,
): Promise<RegisteredAgent | null> {
  const primaryDir = resolveAgentsDir(options);
  const defaultDir = resolveDefaultAgentsDir(options?.env);
  if (path.resolve(defaultDir) === path.resolve(primaryDir)) return null;
  const entries = await scanAgentsDir(
    defaultDir,
    options?.isPidAlive ?? isProcessAlive,
  );
  return matchAgent(entries, query);
}

interface AncestorMatchCandidate {
  readonly entry: RegisteredAgent;
  readonly pidRank: number;
  readonly dirRank: 0 | 1 | 2;
  readonly dirDistance: number;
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
): { readonly dirRank: 0 | 1 | 2; readonly dirDistance: number } {
  if (targetCwd === null) return { dirRank: 0, dirDistance: 0 };
  const canonicalEntry = resolveRealPath(entryDir);
  if (canonicalEntry === targetCwd) return { dirRank: 0, dirDistance: 0 };
  const distance =
    containedDepth(canonicalEntry, targetCwd) ??
    containedDepth(targetCwd, canonicalEntry);
  return distance === null
    ? { dirRank: 2, dirDistance: Number.POSITIVE_INFINITY }
    : { dirRank: 1, dirDistance: distance };
}

function isWakeableAgentEntry(entry: RegisteredAgent): boolean {
  return entry.cli !== "generic" || Boolean(entry.identity.socket);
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
  const candWakeable = isWakeableAgentEntry(candidate.entry);
  const bestWakeable = isWakeableAgentEntry(currentBest.entry);
  if (candWakeable !== bestWakeable) return candWakeable;
  return (
    candidate.entry.registeredAt.localeCompare(currentBest.entry.registeredAt) >
    0
  );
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
    const candidate = { entry, pidRank, dirRank, dirDistance };
    if (isBetterAncestorCandidate(candidate, best)) best = candidate;
  }
  return best?.entry ?? null;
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

export async function findAgentByAncestorPids(
  pids: readonly number[],
  options?: FindAgentByAncestorPidsOptions,
): Promise<RegisteredAgent | null> {
  const pidOrder = buildPidOrderMap(pids);
  if (pidOrder.size === 0) return null;

  const opts = options ?? {};
  const checkPid = opts.isPidAlive ?? isProcessAlive;
  const trimmedCwd = opts.cwd?.trim();
  const targetCwd = trimmedCwd ? resolveRealPath(trimmedCwd) : null;
  const primaryDir = resolveAgentsDir(opts);
  const primaryEntries =
    (await tryProviderListAgents(opts)) ??
    (await scanAgentsDir(primaryDir, checkPid));
  const defaultDir = resolveDefaultAgentsDir(opts.env);
  const scanFallback =
    opts.fallbackDefaultDir !== false &&
    path.resolve(defaultDir) !== path.resolve(primaryDir);
  const fallbackEntries = scanFallback
    ? await scanAgentsDir(defaultDir, checkPid)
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
  return defaultAgentName(
    input.directory,
    input.id,
    new Set(input.others.map((entry) => entry.name)),
  );
}

async function detectGitBranch(
  directory: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const clean: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (!k.startsWith("GIT_")) clean[k] = v;
  }
  if (!clean.PATH && process.env.PATH) clean.PATH = process.env.PATH;
  const execOpts = { cwd: directory, env: clean, timeout: 2000 };
  for (const args of [
    ["-C", directory, "rev-parse", "--abbrev-ref", "HEAD"],
    ["-C", directory, "symbolic-ref", "--short", "HEAD"],
  ]) {
    try {
      const { stdout } = await execFileAsync("git", args, execOpts);
      const branch = stdout.trim();
      if (branch && branch !== "HEAD") return branch;
      if (args[2] === "rev-parse") return null;
    } catch {
      // Try next git command
    }
  }
  return null;
}

function resolveExplicitAgentPid(
  options: RegisterAgentOptions,
  checkPid: (pid: number) => boolean,
): number | undefined {
  return (
    options.pid ??
    options.identity.pid ??
    extractLiveSocketPid(options.identity.socket, checkPid) ??
    parsePositivePid((options.env ?? process.env).PAIR_AGENT_PID)
  );
}

function resolveDefaultAgentPid(options: RegisterAgentOptions): number {
  const checkPid = options.isPidAlive ?? isProcessAlive;
  const explicit = resolveExplicitAgentPid(options, checkPid);
  if (explicit !== undefined) return explicit;
  const ancestors = getAncestorPids(process.pid);
  const cliAncestor = findCliAncestorPid(options.identity.cli, ancestors);
  if (cliAncestor && checkPid(cliAncestor.pid)) return cliAncestor.pid;
  if (process.ppid > 0 && checkPid(process.ppid)) return process.ppid;
  return ancestors.find((p) => checkPid(p)) ?? process.pid;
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
  const resolvedName = resolveRegistrationName({
    requested: options.name,
    existing: running.find((entry) => entry.id === id),
    others: running.filter((entry) => entry.id !== id),
    directory,
    id,
  });
  const branch =
    options.branch?.trim() ||
    (await detectGitBranch(directory, options.env ?? process.env));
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
  for (const name of await readAgentFiles(dir)) {
    const filePath = path.join(dir, name);
    const entry = await parseAgentFile(filePath);
    if (entry && (entry.id === trimmed || entry.name === trimmed)) {
      await fs.rm(filePath, { force: true });
      return true;
    }
  }
  return false;
}

export function matchAgent(
  entries: readonly RegisteredAgent[],
  query: string,
): RegisteredAgent | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const exact =
    entries.find((e) => e.id === trimmed) ??
    entries.find((e) => e.name === trimmed);
  if (exact) return exact;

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
    const summary = prefixMatches.map((e) => `${e.name} (${e.id})`).join(", ");
    throw new Error(
      `Ambiguous agent reference "${trimmed}" matches ${prefixMatches.length} agents: ${summary}.`,
    );
  }
  return prefixMatches[0] ?? null;
}
