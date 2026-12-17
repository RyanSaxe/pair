import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const MAX_UNIX_SOCKET_BYTES = 96;

function resolveSocketBaseDir() {
  const candidate = os.tmpdir();
  if (process.platform === "win32") return candidate;
  const projected = Buffer.byteLength(
    path.join(candidate, "pw-XXXXXX", "w.sock"),
  );
  return projected <= MAX_UNIX_SOCKET_BYTES ? candidate : "/tmp";
}

function startSocketListener(deliver) {
  const dir = fs.mkdtempSync(path.join(resolveSocketBaseDir(), "pw-"));
  const socket =
    process.platform === "win32"
      ? `\\\\.\\pipe\\${path.basename(dir)}`
      : path.join(dir, "w.sock");
  const server = net.createServer((connection) => {
    let buffer = "";
    let handled = false;
    connection.setEncoding("utf8");
    connection.on("data", (chunk) => {
      if (handled) return;
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      handled = true;
      const raw = buffer.slice(0, newline);
      void Promise.resolve()
        .then(() => deliver(JSON.parse(raw)))
        .then((value) => {
          connection.end(
            value === undefined ? "ok\n" : `ok ${JSON.stringify(value)}\n`,
          );
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          connection.end(`${message}\n`);
        });
    });
  });
  server.listen(socket);
  return {
    socket,
    close() {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function resolveAgentsDir() {
  const envState = process.env.PAIR_STATE_DIR?.trim();
  if (envState) return path.join(path.resolve(envState), "agents");
  const xdgState = process.env.XDG_STATE_HOME?.trim();
  if (xdgState) return path.join(path.resolve(xdgState), "pair", "agents");
  return path.join(os.homedir(), ".local", "state", "pair", "agents");
}

function buildAgentName(directory, id) {
  const rawBase = path
    .basename(directory)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const base = rawBase || "agent";
  const digest = crypto.createHash("sha256").update(id).digest();
  const suffix = (digest[0] ?? 0).toString(16).padStart(2, "0");
  return `${base}-${suffix}`;
}

function registerSessionAgent(sessionId, directory, socket) {
  if (!sessionId) return null;
  const resolvedDir = path.resolve(directory || process.cwd());
  const id = `opencode:${sessionId}`;
  const agentsDir = resolveAgentsDir();
  fs.mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  const safeName = `${id.replace(/[^a-zA-Z0-9._-]/g, "-")}.json`;
  const filePath = path.join(agentsDir, safeName);
  const tmpPath = path.join(
    agentsDir,
    `.${safeName}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );
  const payload = {
    id,
    name: buildAgentName(resolvedDir, id),
    cli: "opencode",
    directory: resolvedDir,
    branch: null,
    pid: process.pid,
    identity: {
      cli: "opencode",
      id: sessionId,
      sessionId,
      socket,
      pid: process.pid,
      cwd: resolvedDir,
    },
    registeredAt: new Date().toISOString(),
  };
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, filePath);
  return filePath;
}

function parseSubagentTitle(title) {
  const [, named, agent] = /^(.*) \(@(.+) subagent\)$/.exec(title ?? "") ?? [];
  return { task: named ?? title, agent };
}

function newestSubagent(children, name) {
  const wanted = name.toLowerCase();
  const named = children.filter((child) => {
    const parsed = parseSubagentTitle(child.title);
    return [child.title, child.agent, parsed.task, parsed.agent].some(
      (value) => typeof value === "string" && value.toLowerCase() === wanted,
    );
  });
  if (named.length === 0) {
    throw new Error(`No opencode subagent named "${name}".`);
  }
  return named.reduce((newest, child) =>
    (child.time?.created ?? 0) > (newest.time?.created ?? 0) ? child : newest,
  );
}

async function resolveSubagentTarget(client, session, subagent) {
  if (!subagent) return null;
  const { data, error } = await client.session.children({
    path: { id: session },
  });
  if (error) {
    throw new Error(`opencode subagent list failed: ${JSON.stringify(error)}`);
  }
  return newestSubagent(data, subagent);
}

async function deliverToOpenCode(client, payload) {
  const { session, text, subagent, query } = payload ?? {};
  if (query === "session") {
    const { data, error } = await client.session.get({
      path: { id: session },
    });
    if (error) {
      throw new Error(
        `opencode session lookup failed: ${JSON.stringify(error)}`,
      );
    }
    return { parentID: data.parentID, title: data.title, open: true };
  }
  const child = await resolveSubagentTarget(client, session, subagent);
  const { error } = await client.session.promptAsync({
    path: { id: child?.id ?? session },
    body: {
      ...(child?.agent ? { agent: child.agent } : {}),
      parts: [{ type: "text", text }],
    },
  });
  if (error) {
    throw new Error(`opencode prompt failed: ${JSON.stringify(error)}`);
  }
  return undefined;
}

// OpenCode loads this file as a plugin and invokes every named export.
export const PairWake = ({ client }) => {
  const registeredFiles = new Set();
  const listener = startSocketListener((payload) =>
    deliverToOpenCode(client, payload),
  );
  const buildEnvVars = (sessionID) => ({
    PAIR_OPENCODE_SOCKET: listener.socket,
    PAIR_OPENCODE_PID: String(process.pid),
    ...(sessionID ? { PAIR_OPENCODE_SESSION: sessionID } : {}),
  });
  return Promise.resolve({
    "shell.env": ({ sessionID }, output) => {
      Object.assign(output.env, buildEnvVars(sessionID));
    },
    event: ({ event }) => {
      if (event?.type !== "session.created") return;
      const info = event.properties?.info;
      if (!info || info.parentID) return;
      try {
        const file = registerSessionAgent(
          info.id,
          info.directory,
          listener.socket,
        );
        if (file) registeredFiles.add(file);
      } catch {
        // Best-effort agent registration; never disrupt OpenCode.
      }
    },
    dispose: () => {
      listener.close();
      for (const file of registeredFiles) {
        fs.rmSync(file, { force: true });
      }
      registeredFiles.clear();
    },
  });
};
