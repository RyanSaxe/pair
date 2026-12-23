import { spawn } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

const MAX_EXCERPT_BYTES = 4096;
const MAX_EXCERPT_LINES = 10;
const MAX_EXCERPT_CHARS = 900;
const DEFAULT_PREFLIGHT_TIMEOUT_MS = 10_000;

export function formatStartupErrorExcerpt(raw: string): string {
  const lines = raw
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return "";
  const joined = lines.slice(0, MAX_EXCERPT_LINES).join(" | ");
  return joined.length > MAX_EXCERPT_CHARS
    ? `${joined.slice(0, MAX_EXCERPT_CHARS - 1)}…`
    : joined;
}

export function readLogOffset(logPath: string): number {
  try {
    return statSync(logPath).size;
  } catch {
    return 0;
  }
}

export function readLogSinceOffset(logPath: string, offset: number): string {
  try {
    const size = statSync(logPath).size;
    if (size <= 0) return "";
    const start =
      offset >= 0 && offset < size
        ? offset
        : Math.max(0, size - MAX_EXCERPT_BYTES);
    const length = Math.min(size - start, MAX_EXCERPT_BYTES);
    const buf = Buffer.alloc(length);
    const fd = openSync(logPath, "r");
    try {
      readSync(fd, buf, 0, length, start);
    } finally {
      closeSync(fd);
    }
    return formatStartupErrorExcerpt(buf.toString("utf8"));
  } catch {
    return "";
  }
}

function runPreflightChild(options: {
  readonly entrypoint: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
}): Promise<{
  readonly code: number | null;
  readonly output: string;
  readonly timedOut: boolean;
}> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [options.entrypoint, "hub", "--check"],
      {
        stdio: ["ignore", "pipe", "pipe"],
        cwd: os.homedir(),
        env: options.env,
      },
    );
    let output = "";
    let timedOut = false;
    const append = (chunk: Buffer): void => {
      if (output.length < MAX_EXCERPT_BYTES) {
        output += chunk.toString("utf8");
      }
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs);
    timer.unref();
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, output, timedOut });
    });
  });
}

export async function preflightDaemonEntrypoint(options: {
  readonly entrypoint: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}): Promise<void> {
  const tempStateDir = mkdtempSync(path.join(os.tmpdir(), "pair-hub-check-"));
  try {
    const result = await runPreflightChild({
      entrypoint: options.entrypoint,
      env: {
        ...options.env,
        PAIR_STATE_DIR: tempStateDir,
        PAIR_HUB_PORT: "0",
        PAIR_HUB_HOST: "127.0.0.1",
        PAIR_WAKE: "off",
      },
      timeoutMs: options.timeoutMs ?? DEFAULT_PREFLIGHT_TIMEOUT_MS,
    });
    if (result.timedOut) {
      throw new Error(
        `New pair hub build timed out during startup check (${options.entrypoint}).`,
      );
    }
    if (result.code !== 0) {
      const excerpt = formatStartupErrorExcerpt(result.output);
      const detail = excerpt ? ` ${excerpt}` : "";
      throw new Error(
        `New pair hub build failed startup check (exit ${result.code ?? 1}); existing hub left running.${detail}`,
      );
    }
  } finally {
    rmSync(tempStateDir, { recursive: true, force: true });
  }
}
