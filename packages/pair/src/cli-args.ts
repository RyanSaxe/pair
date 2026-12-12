const BOOLEAN_FLAGS = new Set([
  "json",
  "check",
  "ack",
  "plan-first",
  "help",
  "offline",
  "replace",
  "all",
  "hook",
]);

export interface PairCliIo {
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly stdinText?: string;
  readonly fetchImpl?: typeof fetch;
  readonly isPidAlive?: (pid: number) => boolean;
}

export interface ResolvedCliIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly stdinText?: string;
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
    stdinText: io.stdinText,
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
