import { execFile, execFileSync } from "node:child_process";
import {
  constants as fsConstants,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type {
  ProcessRunOptions,
  ProcessRunResult,
  ProcessRunner,
} from "./types.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_ANCESTOR_DEPTH = 8;
const PS_TIMEOUT_MS = 1000;
const WIN_PS_TIMEOUT_MS = 8000;

export function getErrorCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null || !("code" in err)) {
    return undefined;
  }
  const code = Reflect.get(err, "code");
  return typeof code === "string" ? code : undefined;
}

export function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return getErrorCode(err) === "EPERM";
  }
}

export function parsePositivePid(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw.trim());
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function extractLiveSocketPid(
  socketPath: string | undefined,
  checkPid: (pid: number) => boolean = isProcessAlive,
): number | undefined {
  if (!socketPath) return undefined;
  const match = /(?:^|[\\/])(\d+)\.sock$/i.exec(socketPath.trim());
  const parsed = parsePositivePid(match?.[1]);
  return parsed !== undefined && checkPid(parsed) ? parsed : undefined;
}

export function readProcessStartMs(pid: number): number | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const stdout =
      process.platform === "win32"
        ? execFileSync(
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`,
            ],
            {
              encoding: "utf8",
              timeout: WIN_PS_TIMEOUT_MS,
              stdio: ["ignore", "pipe", "ignore"],
              windowsHide: true,
            },
          )
        : execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
            encoding: "utf8",
            env: { ...process.env, LC_ALL: "C" },
            timeout: PS_TIMEOUT_MS,
            stdio: ["ignore", "pipe", "ignore"],
          });
    const startMs = Date.parse(stdout.trim());
    return Number.isNaN(startMs) ? null : startMs;
  } catch {
    return null;
  }
}

/**
 * Whether `pid` still names the process that held it at `sinceMs`. The system
 * reuses process IDs, so a process that started later is a different one.
 */
export function isSameProcessSince(pid: number, sinceMs: number): boolean {
  if (!isProcessAlive(pid)) return false;
  const startMs = readProcessStartMs(pid);
  return startMs !== null && startMs <= sinceMs;
}

function readParentPid(pid: number): number | null {
  if (pid === process.pid) {
    return Number.isInteger(process.ppid) && process.ppid > 1
      ? process.ppid
      : null;
  }
  if (process.platform === "win32") return null;
  try {
    const stdout = execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: PS_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const parsed = Number(stdout.trim());
    return Number.isInteger(parsed) && parsed > 1 ? parsed : null;
  } catch {
    return null;
  }
}

const CLI_EXECUTABLE_NAMES: Readonly<Record<string, readonly string[]>> = {
  antigravity: ["agy", "antigravity"],
  "claude-code": ["claude"],
  codex: ["codex"],
  copilot: ["copilot"],
  opencode: ["opencode"],
  pi: ["pi"],
};

const JS_RUNTIMES = new Set(["node", "bun", "deno"]);

function readProcessCommandLine(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0 || process.platform === "win32") {
    return null;
  }
  try {
    const stdout = execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: PS_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const trimmed = stdout.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

function splitCommandWords(commandLine: string): string[] {
  return [...commandLine.matchAll(/"([^"]*)"|(\S+)/g)].map(
    ([, quoted, bare]) => quoted ?? bare ?? "",
  );
}

function baseCommandName(token: string | undefined): string {
  if (!token) return "";
  return path
    .basename(token)
    .replace(/\.exe$/i, "")
    .toLowerCase();
}

function matchesCliCommand(cli: string, commandLine: string): boolean {
  const names = CLI_EXECUTABLE_NAMES[cli];
  if (!names) return false;
  const words = splitCommandWords(commandLine);
  const first = baseCommandName(words[0]);
  if (names.includes(first)) return true;
  if (!JS_RUNTIMES.has(first)) return false;
  const second = baseCommandName(words[1]);
  return names.includes(second);
}

const AGY_NON_INTERACTIVE_SUBCOMMANDS = new Set(["acp", "agentapi"]);
const AGY_NON_INTERACTIVE_FLAGS = new Set([
  "-p",
  "--print",
  "--prompt",
  "--input-format",
]);
const AGY_INTERACTIVE_FLAGS = new Set(["-i", "--prompt-interactive"]);

export function isNonInteractiveAgyCommand(commandLine: string): boolean {
  const words = splitCommandWords(commandLine);
  if (AGY_NON_INTERACTIVE_SUBCOMMANDS.has(words[1] ?? "")) return true;
  for (const word of words.slice(1)) {
    if (word === "--") return false;
    const flag = word.split("=", 1)[0] ?? "";
    if (AGY_INTERACTIVE_FLAGS.has(flag)) return false;
    if (AGY_NON_INTERACTIVE_FLAGS.has(flag)) return true;
  }
  return false;
}

export function findCliAncestorPid(
  cli: string,
  ancestors: readonly number[],
  readCommand: (pid: number) => string | null = readProcessCommandLine,
): { readonly pid: number; readonly commandLine: string } | null {
  for (const pid of ancestors) {
    const commandLine = readCommand(pid);
    if (commandLine && matchesCliCommand(cli, commandLine)) {
      return { pid, commandLine };
    }
  }
  return null;
}

export function getAncestorPids(
  startPid: number = process.pid,
): readonly number[] {
  if (!Number.isInteger(startPid) || startPid <= 1) return [];
  const ancestors: number[] = [];
  const seen = new Set<number>([startPid]);
  let current = startPid;
  while (ancestors.length < MAX_ANCESTOR_DEPTH) {
    const parent = readParentPid(current);
    if (parent === null || seen.has(parent)) break;
    seen.add(parent);
    ancestors.push(parent);
    current = parent;
  }
  return ancestors;
}

export function isExecTimeoutError(err: unknown): boolean {
  const cause = err instanceof Error ? err.cause : undefined;
  if (typeof cause === "object" && cause !== null) {
    if (
      Reflect.get(cause, "killed") === true ||
      Reflect.get(cause, "signal") === "SIGTERM" ||
      Reflect.get(cause, "code") === "ETIMEDOUT"
    ) {
      return true;
    }
  }
  return /timed?\s*out/i.test(getErrorMessage(err));
}

export const defaultRunProcess: ProcessRunner = (
  command: string,
  args: readonly string[],
  options?: ProcessRunOptions,
): Promise<ProcessRunResult> =>
  new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      {
        cwd: options?.cwd,
        env: options?.env ?? process.env,
        timeout: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            new Error((stderr || stdout || error.message).trim(), {
              cause: error,
            }),
          );
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });

export function resolveHomeDir(options?: {
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
}): string {
  const explicit = options?.homeDir?.trim() || options?.env?.HOME?.trim();
  return explicit ? path.resolve(explicit) : os.homedir();
}

export function resolveRealPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch (err) {
    if (getErrorCode(err) === "ENOENT") return false;
    throw err;
  }
}

export async function checkReadonlySymlink(targetPath: string): Promise<{
  readonly isSymlink: boolean;
  readonly readonly: boolean;
  readonly dangling?: boolean;
}> {
  let stat: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    stat = await fs.lstat(targetPath);
  } catch (err) {
    return getErrorCode(err) === "ENOENT"
      ? { isSymlink: false, readonly: false }
      : { isSymlink: true, readonly: true };
  }
  if (!stat.isSymbolicLink()) return { isSymlink: false, readonly: false };
  try {
    const targetStat = await fs.stat(targetPath);
    if ((targetStat.mode & 0o222) === 0) {
      return { isSymlink: true, readonly: true };
    }
    await fs.access(targetPath, fsConstants.W_OK);
    return { isSymlink: true, readonly: false };
  } catch (err) {
    return {
      isSymlink: true,
      readonly: true,
      dangling: getErrorCode(err) === "ENOENT",
    };
  }
}

const READONLY_ERR_CODES = new Set(["EACCES", "EROFS", "EPERM"]);

export async function writeTextConfigSafe(
  configPath: string,
  text: string,
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly detail: string }
> {
  const linkInfo = await checkReadonlySymlink(configPath);
  const kind = linkInfo.dangling ? "dangling symlink" : "read-only symlink";
  const readonlyMsg = `${configPath} is a ${kind} (for example, managed by Nix). Configure it manually using the snippet.`;
  if (linkInfo.readonly) return { ok: false, detail: readonlyMsg };
  try {
    const writeTarget = linkInfo.isSymlink
      ? await fs.realpath(configPath)
      : configPath;
    await fs.mkdir(path.dirname(writeTarget), { recursive: true });
    await fs.writeFile(writeTarget, text, "utf8");
    return { ok: true };
  } catch (err) {
    const code = getErrorCode(err);
    if (code && READONLY_ERR_CODES.has(code)) {
      return {
        ok: false,
        detail: linkInfo.isSymlink
          ? readonlyMsg
          : `Cannot write ${configPath} (${code}). Configure it manually using the snippet.`,
      };
    }
    throw err;
  }
}

function parseBoolFlagToken(
  token: string,
  allowed: ReadonlySet<string>,
  strict: boolean,
): string | null | undefined {
  if (!token.startsWith("--")) return undefined;
  const eq = token.indexOf("=");
  if (eq <= 2) return undefined;
  const key = token.slice(2, eq).toLowerCase();
  if (!allowed.has(key)) return undefined;
  const raw = token.slice(eq + 1);
  const val = raw.trim().toLowerCase();
  if (val === "true" || val === "1") return `--${key}`;
  if (val === "false" || val === "0") return null;
  if (strict) {
    throw new Error(
      `Invalid boolean value "${raw}" for "--${key}". Expected true or false.`,
    );
  }
  return null;
}

export function normalizeBooleanFlags(
  argv: readonly string[],
  flagNames: readonly string[],
  options?: { readonly strict?: boolean },
): string[] {
  const allowed = new Set(flagNames.map((n) => n.toLowerCase()));
  const strict = options?.strict ?? false;
  const out: string[] = [];
  for (const token of argv) {
    const parsed = parseBoolFlagToken(token, allowed, strict);
    if (parsed === undefined) out.push(token);
    else if (parsed !== null) out.push(parsed);
  }
  return out;
}

const DEFAULT_SOCKET_TIMEOUT_MS = 5000;
const EXITED_SOCKET_CODES = new Set(["ENOENT", "ECONNREFUSED"]);
const MAX_UNIX_SOCKET_PATH_BYTES = 96;

export interface SocketListenerOptions {
  readonly socketPath?: string;
  readonly dir?: string;
}

export interface SocketListener {
  readonly socketPath: string;
  close(): Promise<void>;
}

export interface SocketSendOptions {
  readonly timeoutMs?: number;
}

export type SocketSendResult =
  | { readonly ok: true; readonly value?: unknown }
  | { readonly ok: false; readonly code?: string; readonly reason: string };

export type SocketDeliverHandler = (payload: unknown) => unknown;

function resolveSocketBaseDir(requestedDir?: string): string {
  const candidate = requestedDir ?? os.tmpdir();
  if (process.platform === "win32") return candidate;
  const projectedBytes = Buffer.byteLength(
    path.join(candidate, "pw-XXXXXX", "w.sock"),
  );
  return projectedBytes <= MAX_UNIX_SOCKET_PATH_BYTES ? candidate : "/tmp";
}

function allocateSocketPath(options?: SocketListenerOptions): {
  readonly socketPath: string;
  readonly ownedDir: string | null;
} {
  if (options?.socketPath) {
    return { socketPath: options.socketPath, ownedDir: null };
  }
  const ownedDir = mkdtempSync(
    path.join(resolveSocketBaseDir(options?.dir), "pw-"),
  );
  const socketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\${path.basename(ownedDir)}`
      : path.join(ownedDir, "w.sock");
  return { socketPath, ownedDir };
}

function handleSocketConnection(
  connection: net.Socket,
  deliver: SocketDeliverHandler,
): void {
  let buffer = "";
  let handled = false;
  connection.setEncoding("utf8");
  connection.on("data", (chunk: string) => {
    if (handled) return;
    buffer += chunk;
    const newline = buffer.indexOf("\n");
    if (newline < 0) return;
    handled = true;
    void (async () => {
      try {
        const value = await deliver(JSON.parse(buffer.slice(0, newline)));
        connection.end(
          value === undefined ? "ok\n" : `ok ${JSON.stringify(value)}\n`,
        );
      } catch (err) {
        connection.end(`${getErrorMessage(err)}\n`);
      }
    })();
  });
}

export function listenSocket(
  deliver: SocketDeliverHandler,
  options?: SocketListenerOptions,
): Promise<SocketListener> {
  const { socketPath, ownedDir } = allocateSocketPath(options);
  const server = net.createServer((connection) => {
    handleSocketConnection(connection, deliver);
  });
  return new Promise((resolve, reject) => {
    server.once("error", (err) => {
      if (ownedDir) rmSync(ownedDir, { recursive: true, force: true });
      reject(err);
    });
    server.listen(socketPath, () => {
      resolve({
        socketPath,
        async close(): Promise<void> {
          await new Promise<void>((done) => {
            server.close(() => done());
          });
          if (ownedDir) {
            await fs.rm(ownedDir, { recursive: true, force: true });
          } else if (process.platform !== "win32") {
            await fs.rm(socketPath, { force: true });
          }
        },
      });
    });
  });
}

function describeSocketError(err: Error, socketPath: string): SocketSendResult {
  const code = getErrorCode(err);
  if (code && EXITED_SOCKET_CODES.has(code)) {
    return {
      ok: false,
      code,
      reason: `Agent listener unreachable (${code} ${socketPath})`,
    };
  }
  return {
    ok: false,
    code,
    reason: err.message || `Wake socket error (${socketPath})`,
  };
}

function parseSocketReply(reply: string): SocketSendResult {
  const trimmed = reply.trim();
  const match = /^ok(?: (.*))?$/s.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      reason: trimmed || "Wake listener closed without acknowledging",
    };
  }
  const rest = match[1];
  if (rest === undefined) return { ok: true };
  try {
    return { ok: true, value: JSON.parse(rest) };
  } catch {
    return { ok: true, value: rest };
  }
}

function runSocketClient(
  socketPath: string,
  options: SocketSendOptions | undefined,
  setup: (
    client: net.Socket,
    finish: (result: SocketSendResult) => void,
  ) => void,
): Promise<SocketSendResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_SOCKET_TIMEOUT_MS;
  return new Promise((resolve) => {
    let settled = false;
    const client = net.connect(socketPath);
    const finish = (result: SocketSendResult): void => {
      if (settled) return;
      settled = true;
      client.destroy();
      resolve(result);
    };
    client.setTimeout(timeoutMs, () => {
      finish({
        ok: false,
        code: "ETIMEDOUT",
        reason: `Wake socket timed out after ${timeoutMs}ms (${socketPath})`,
      });
    });
    client.on("error", (err) => {
      finish(describeSocketError(err, socketPath));
    });
    setup(client, finish);
  });
}

export function sendSocketRequest(
  socketPath: string,
  payload: unknown,
  options?: SocketSendOptions,
): Promise<SocketSendResult> {
  return runSocketClient(socketPath, options, (client, finish) => {
    let reply = "";
    client.setEncoding("utf8");
    client.on("data", (chunk: string) => {
      reply += chunk;
    });
    client.on("end", () => {
      finish(parseSocketReply(reply));
    });
    client.write(`${JSON.stringify(payload)}\n`);
  });
}

export function sendSocketLines(
  socketPath: string,
  lines: readonly string[],
  options?: SocketSendOptions,
): Promise<SocketSendResult> {
  return runSocketClient(socketPath, options, (client, finish) => {
    client.on("close", () => {
      finish({ ok: true });
    });
    client.end(`${lines.join("\n")}\n`);
  });
}
