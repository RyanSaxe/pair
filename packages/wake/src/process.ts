import { execFile } from "node:child_process";
import type {
  ProcessRunOptions,
  ProcessRunResult,
  ProcessRunner,
} from "./types.ts";

const DEFAULT_TIMEOUT_MS = 30_000;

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
