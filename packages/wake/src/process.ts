import { execFile, execFileSync } from "node:child_process";
import type {
  ProcessRunOptions,
  ProcessRunResult,
  ProcessRunner,
} from "./types.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_ANCESTOR_DEPTH = 8;
const PS_TIMEOUT_MS = 1000;
const WIN_PS_TIMEOUT_MS = 8000;

export function readErrorProp(err: unknown, key: string): unknown {
  if (typeof err === "object" && err !== null && key in err) {
    return Reflect.get(err, key);
  }
  return undefined;
}

export function getErrorCode(err: unknown): string | undefined {
  const code = readErrorProp(err, "code");
  return typeof code === "string" ? code : undefined;
}

export function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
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
    const killed = Reflect.get(cause, "killed");
    const signal = Reflect.get(cause, "signal");
    const code = Reflect.get(cause, "code");
    if (killed === true || signal === "SIGTERM" || code === "ETIMEDOUT") {
      return true;
    }
  }
  return /timed?\s*out/i.test(getErrorMessage(err));
}

export const defaultRunProcess: ProcessRunner = (
  command: string,
  args: readonly string[],
  options?: ProcessRunOptions,
): Promise<ProcessRunResult> => {
  return new Promise((resolve, reject) => {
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
          const text = (stderr || stdout || error.message).trim();
          reject(new Error(text, { cause: error }));
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
};
