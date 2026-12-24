/**
 * Stream-JSON parsers for Claude Code, Codex, and Antigravity CLI runs,
 * plus prose quality and compile-retry signal extractors.
 */

function isObject(value) {
  return Boolean(value) && typeof value === "object";
}

function previewText(value, maxLen = 300) {
  if (typeof value === "string") return value.slice(0, maxLen);
  if (value === undefined || value === null) return "";
  try {
    return JSON.stringify(value).slice(0, maxLen);
  } catch {
    return String(value).slice(0, maxLen);
  }
}

function optionalFullText(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function extractFullResultText(value) {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  if (isObject(value) && Array.isArray(value.content)) {
    return extractBlockContentText(value.content);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function extractGuidanceFromField(value, depth) {
  if (typeof value === "string") return extractGuidanceText(value);
  if (isObject(value)) return extractGuidanceFromObject(value, depth + 1);
  return null;
}

function extractGuidanceFromObject(parsed, depth = 0) {
  if (!isObject(parsed) || depth > 2) return null;
  if (typeof parsed.guidance === "string" && parsed.guidance.trim()) {
    return parsed.guidance.trim();
  }
  if (Array.isArray(parsed.content)) {
    return extractGuidanceText(extractBlockContentText(parsed.content));
  }
  for (const key of ["result", "output", "text"]) {
    const found = extractGuidanceFromField(parsed[key], depth);
    if (found) return found;
  }
  return null;
}

const GUIDANCE_FIELD_RE = /"guidance"\s*:\s*"((?:[^"\\]|\\.)+)"/;

function parseJsonGuidance(rawText) {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  try {
    return extractGuidanceFromObject(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

function decodeRegexGuidance(rawMatch) {
  try {
    const decoded = JSON.parse(`"${rawMatch}"`);
    return typeof decoded === "string" ? decoded.trim() || null : null;
  } catch {
    return rawMatch.trim() || null;
  }
}

export function extractGuidanceText(rawText) {
  if (typeof rawText !== "string" || !rawText.includes("guidance")) return null;
  const fromJson = parseJsonGuidance(rawText);
  if (fromJson) return fromJson;
  const match = GUIDANCE_FIELD_RE.exec(rawText);
  return match ? decodeRegexGuidance(match[1]) : null;
}

function extractWarningsFromField(value, depth) {
  if (typeof value === "string") return extractCompilerWarnings(value);
  if (isObject(value)) return extractWarningsFromObject(value, depth + 1);
  return [];
}

function extractWarningsFromObject(parsed, depth = 0) {
  if (!isObject(parsed) || depth > 2) return [];
  if (Array.isArray(parsed.warnings)) {
    return parsed.warnings
      .filter((w) => typeof w === "string" && w.trim().length > 0)
      .map((w) => w.trim());
  }
  if (Array.isArray(parsed.content)) {
    return extractCompilerWarnings(extractBlockContentText(parsed.content));
  }
  for (const key of ["result", "output", "text"]) {
    const found = extractWarningsFromField(parsed[key], depth);
    if (found.length > 0) return found;
  }
  return [];
}

export function extractCompilerWarnings(rawText) {
  if (typeof rawText !== "string" || !rawText.includes("warnings")) return [];
  const trimmed = rawText.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return [];
  try {
    return extractWarningsFromObject(JSON.parse(trimmed));
  } catch {
    return [];
  }
}

function normalizeMcpToolName(rawName) {
  const match = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(rawName);
  if (match) {
    return { mcpServer: match[1], tool: match[2] };
  }
  return { tool: rawName };
}

export function parseNdjson(rawOutput) {
  const events = [];
  for (const line of rawOutput.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (isObject(parsed)) events.push(parsed);
    } catch {
      // Ignore non-JSON log lines interleaved on stdout.
    }
  }
  return events;
}

function extractBlockContentText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) =>
        isObject(item) && typeof item.text === "string" ? item.text : "",
      )
      .join("\n");
  }
  return previewText(content);
}

function recordClaudeAssistantBlock(block, state) {
  if (block.type === "tool_use" && typeof block.name === "string") {
    const id = String(block.id ?? `call-${state.orderedIds.length}`);
    const norm = normalizeMcpToolName(block.name);
    state.orderedIds.push(id);
    state.traceById.set(id, {
      index: state.orderedIds.length,
      tool: norm.tool,
      ...(norm.mcpServer ? { mcpServer: norm.mcpServer } : {}),
      rawToolName: block.name,
      arguments: block.input,
      isError: false,
    });
    return;
  }
  if (block.type === "text" && typeof block.text === "string") {
    state.finalResponsePreview = block.text.slice(0, 600);
  }
}

function collectClaudeAssistant(ev, state) {
  const content = isObject(ev.message) ? ev.message.content : null;
  if (!Array.isArray(content)) return;
  for (const block of content) {
    if (isObject(block)) recordClaudeAssistantBlock(block, state);
  }
}

function recordClaudeToolResult(block, state) {
  if (block.type !== "tool_result" || typeof block.tool_use_id !== "string") {
    return;
  }
  const existing = state.traceById.get(block.tool_use_id);
  if (!existing) return;
  const isError = Boolean(block.is_error);
  const contentText = extractBlockContentText(block.content);
  const guidance = extractGuidanceText(contentText);
  const warnings = extractCompilerWarnings(contentText);
  if (isError) {
    state.errors.push(`${existing.tool}: ${contentText.slice(0, 240)}`);
  }
  state.traceById.set(block.tool_use_id, {
    ...existing,
    isError,
    hasGuidance: Boolean(guidance),
    ...(guidance ? { guidancePreview: guidance.slice(0, 200) } : {}),
    ...(warnings.length > 0 ? { warnings, warningCount: warnings.length } : {}),
    ...(isError ? { errorText: contentText.slice(0, 400) } : {}),
    resultPreview: contentText.slice(0, 300),
  });
}

function collectClaudeUser(ev, state) {
  const content = isObject(ev.message) ? ev.message.content : null;
  if (!Array.isArray(content)) return;
  for (const block of content) {
    if (isObject(block)) recordClaudeToolResult(block, state);
  }
}

function handleClaudeSystemInit(ev, state) {
  if (typeof ev.model === "string") state.model = ev.model;
  if (!Array.isArray(ev.mcp_servers)) return;
  state.mcpConnected = ev.mcp_servers.some(
    (s) => String(s?.name).includes("pair") && s?.status === "connected",
  );
}

function handleClaudeResult(ev, state) {
  if (typeof ev.total_cost_usd === "number") state.costUsd = ev.total_cost_usd;
  if (typeof ev.result === "string" && ev.result.trim()) {
    state.finalResponsePreview = ev.result.slice(0, 600);
  }
  if (ev.is_error) {
    state.errors.push(`result_error: ${previewText(ev.result ?? ev.subtype)}`);
  }
}

export function parseClaudeEvents(events) {
  const state = {
    mcpConnected: false,
    model: undefined,
    costUsd: undefined,
    finalResponsePreview: "",
    errors: [],
    traceById: new Map(),
    orderedIds: [],
  };
  for (const ev of events) {
    if (ev.type === "system" && ev.subtype === "init") {
      handleClaudeSystemInit(ev, state);
    } else if (ev.type === "assistant") {
      collectClaudeAssistant(ev, state);
    } else if (ev.type === "user") {
      collectClaudeUser(ev, state);
    } else if (ev.type === "result") {
      handleClaudeResult(ev, state);
    }
  }
  const toolTrace = state.orderedIds
    .map((id) => state.traceById.get(id))
    .filter(Boolean);
  const inferredMcp = toolTrace.some(
    (t) => t.mcpServer?.includes("pair") && !t.isError,
  );
  return {
    mcpConnected: state.mcpConnected || inferredMcp,
    model: state.model,
    costUsd: state.costUsd,
    toolTrace,
    errors: state.errors,
    finalResponsePreview: state.finalResponsePreview,
  };
}

function isCodexItemError(item) {
  const hasResultErr = isObject(item.result) && Boolean(item.result.isError);
  return Boolean(item.error) || item.status === "failed" || hasResultErr;
}

function recordCodexMcpCall(item, state) {
  const server = String(item.server ?? "");
  const tool = String(item.tool ?? "");
  const isError = isCodexItemError(item);
  if (server.includes("pair")) state.mcpConnected = true;
  const fullText = extractFullResultText(item.error ?? item.result);
  const guidance = extractGuidanceText(fullText);
  const warnings = extractCompilerWarnings(fullText);
  if (isError) state.errors.push(`${tool}: ${fullText.slice(0, 240)}`);
  const entry = {
    index: state.toolTrace.length + 1,
    tool,
    mcpServer: server,
    rawToolName: `${server}:${tool}`,
    arguments: item.arguments,
    isError,
    hasGuidance: Boolean(guidance),
    resultPreview: fullText.slice(0, 300),
  };
  if (guidance) entry.guidancePreview = guidance.slice(0, 200);
  if (warnings.length > 0) {
    entry.warnings = warnings;
    entry.warningCount = warnings.length;
  }
  if (isError) entry.errorText = fullText.slice(0, 400);
  state.toolTrace.push(entry);
}

function collectCodexItem(item, state) {
  if (item.type === "mcp_tool_call") {
    recordCodexMcpCall(item, state);
    return;
  }
  if (item.type === "command_execution") {
    const isError = typeof item.exit_code === "number" && item.exit_code !== 0;
    state.toolTrace.push({
      index: state.toolTrace.length + 1,
      tool: "shell",
      rawToolName: "command_execution",
      arguments: { command: item.command },
      isError,
      resultPreview: previewText(item.aggregated_output ?? "", 200),
    });
    return;
  }
  if (item.type === "agent_message" && typeof item.text === "string") {
    state.finalResponsePreview = item.text.slice(0, 600);
  }
}

export function parseCodexEvents(events) {
  const state = {
    mcpConnected: false,
    model: undefined,
    finalResponsePreview: "",
    errors: [],
    toolTrace: [],
  };
  for (const ev of events) {
    if (ev.type === "thread.started" && typeof ev.model === "string") {
      state.model = ev.model;
    } else if (ev.type === "error") {
      state.errors.push(previewText(ev.message ?? ev));
    } else if (ev.type === "item.completed" && isObject(ev.item)) {
      collectCodexItem(ev.item, state);
    }
  }
  return state;
}

function resolveAgyToolMeta(toolInfo, rawName) {
  const params = toolInfo.parameters;
  if (!isObject(params)) {
    return { mcpServer: undefined, tool: rawName, args: params };
  }
  if (rawName === "call_mcp_tool") {
    return {
      mcpServer: String(params.ServerName ?? ""),
      tool: String(params.ToolName ?? rawName),
      args: params.Arguments,
    };
  }
  if (rawName === "list_resources" || rawName === "read_resource") {
    return {
      mcpServer: String(params.ServerName ?? ""),
      tool: rawName,
      args: params,
    };
  }
  return { mcpServer: undefined, tool: rawName, args: params };
}

function isAgyStepError(statusText, errorStr, outputStr) {
  if (statusText === "ERROR" || statusText === "FAILED") return true;
  if (errorStr) return true;
  return Boolean(outputStr && /"isError"\s*:\s*true/.test(outputStr));
}

function pickTextSlice(primary, fallback, maxLen) {
  if (primary) return primary.slice(0, maxLen);
  return fallback;
}

function assignOptional(target, key, value) {
  if (value) target[key] = value;
}

function buildAgyStepEntry(options) {
  const { prev, orderLen, meta, rawName, isError, errorStr, outputStr } =
    options;
  const prior = prev ?? {};
  const guidance = extractGuidanceText(outputStr);
  const warnings = extractCompilerWarnings(outputStr);
  const effectiveWarnings =
    warnings.length > 0 ? warnings : (prior.warnings ?? []);
  const entry = {
    index: prior.index ?? orderLen,
    tool: meta.tool,
    rawToolName: rawName,
    arguments: meta.args ?? prior.arguments,
    isError: isError || Boolean(prior.isError),
    hasGuidance: Boolean(guidance || prior.hasGuidance),
  };
  if (effectiveWarnings.length > 0) {
    entry.warnings = effectiveWarnings;
    entry.warningCount = effectiveWarnings.length;
  }
  assignOptional(entry, "mcpServer", meta.mcpServer);
  assignOptional(
    entry,
    "guidancePreview",
    pickTextSlice(guidance, prior.guidancePreview, 200),
  );
  assignOptional(
    entry,
    "errorText",
    pickTextSlice(errorStr, prior.errorText, 400),
  );
  assignOptional(
    entry,
    "resultPreview",
    pickTextSlice(outputStr, prior.resultPreview, 300),
  );
  return entry;
}

function resolveAgyStepId(su, fallbackIndex) {
  return String(su.step_id ?? su.step_index ?? su.index ?? fallbackIndex);
}

function extractAgyStepPayload(su, toolInfo) {
  const errorStr = optionalFullText(su.error ?? toolInfo.error);
  const outputStr = optionalFullText(
    su.output ?? toolInfo.output ?? su.result ?? toolInfo.result,
  );
  const isError = isAgyStepError(String(su.state ?? ""), errorStr, outputStr);
  return { errorStr, outputStr, isError };
}

function collectAgyToolStep(su, state) {
  const stepId = resolveAgyStepId(su, state.stepOrder.length);
  const toolInfo = isObject(su.tool_info) ? su.tool_info : {};
  const rawName = String(toolInfo.name ?? su.tool_name ?? "unknown");
  const meta = resolveAgyToolMeta(toolInfo, rawName);
  if (meta.mcpServer?.includes("pair")) state.mcpConnected = true;

  const { errorStr, outputStr, isError } = extractAgyStepPayload(su, toolInfo);
  if (!state.stepMap.has(stepId)) state.stepOrder.push(stepId);
  const entry = buildAgyStepEntry({
    prev: state.stepMap.get(stepId),
    orderLen: state.stepOrder.length,
    meta,
    rawName,
    isError,
    errorStr,
    outputStr,
  });
  state.stepMap.set(stepId, entry);
}

function handleAgyResult(ev, state) {
  const res = ev.result ?? ev;
  if (!isObject(res)) return;
  const text = typeof res.response === "string" ? res.response : res.text;
  if (typeof text === "string") state.finalResponsePreview = text.slice(0, 600);
  if (res.status && res.status !== "SUCCESS") {
    state.errors.push(
      `result_status=${String(res.status)}: ${previewText(res.error ?? res.message ?? "")}`,
    );
  }
}

function handleAgyEvent(ev, state) {
  if (ev.event === "init") {
    const init = ev.init ?? ev;
    if (isObject(init) && typeof init.model === "string") {
      state.model = init.model;
    }
    return;
  }
  if (
    ev.event === "step_update" &&
    isObject(ev.step_update) &&
    ev.step_update.step_type === "tool"
  ) {
    collectAgyToolStep(ev.step_update, state);
    return;
  }
  if (ev.event === "result") {
    handleAgyResult(ev, state);
  }
}

function isSameAgyCall(prev, entry) {
  return (
    Boolean(prev) &&
    prev.tool === entry.tool &&
    prev.rawToolName === entry.rawToolName &&
    JSON.stringify(prev.arguments) === JSON.stringify(entry.arguments)
  );
}

function mergeAgyStepEntries(prev, entry) {
  const mergedWarnings =
    entry.warnings?.length > 0 ? entry.warnings : (prev.warnings ?? []);
  const merged = {
    ...prev,
    ...entry,
    index: prev.index,
    isError: prev.isError || entry.isError,
    hasGuidance: Boolean(prev.hasGuidance || entry.hasGuidance),
  };
  if (mergedWarnings.length > 0) {
    merged.warnings = mergedWarnings;
    merged.warningCount = mergedWarnings.length;
  }
  assignOptional(
    merged,
    "guidancePreview",
    entry.guidancePreview ?? prev.guidancePreview,
  );
  assignOptional(merged, "errorText", entry.errorText ?? prev.errorText);
  assignOptional(
    merged,
    "resultPreview",
    entry.resultPreview ?? prev.resultPreview,
  );
  return merged;
}

function collapseConsecutiveAgyDuplicates(entries) {
  const out = [];
  for (const entry of entries) {
    const prev = out[out.length - 1];
    if (isSameAgyCall(prev, entry)) {
      out[out.length - 1] = mergeAgyStepEntries(prev, entry);
    } else {
      out.push({ ...entry, index: out.length + 1 });
    }
  }
  return out;
}

export function parseAgyEvents(events) {
  const state = {
    mcpConnected: false,
    model: undefined,
    finalResponsePreview: "",
    errors: [],
    stepMap: new Map(),
    stepOrder: [],
  };
  for (const ev of events) {
    handleAgyEvent(ev, state);
  }
  const rawTrace = state.stepOrder
    .map((id) => state.stepMap.get(id))
    .filter(Boolean);
  const toolTrace = collapseConsecutiveAgyDuplicates(rawTrace);
  for (const entry of toolTrace) {
    if (entry.isError) {
      const detail = entry.errorText || entry.resultPreview || "error";
      state.errors.push(`${entry.tool}: ${detail.slice(0, 240)}`);
    }
  }
  return {
    mcpConnected: state.mcpConnected,
    model: state.model,
    toolTrace,
    errors: state.errors,
    finalResponsePreview: state.finalResponsePreview,
  };
}

export function parseHarnessEvents(cli, rawStdout) {
  const events = parseNdjson(rawStdout);
  if (cli === "claude") {
    return { ...parseClaudeEvents(events), rawEventCount: events.length };
  }
  if (cli === "codex") {
    return { ...parseCodexEvents(events), rawEventCount: events.length };
  }
  return { ...parseAgyEvents(events), rawEventCount: events.length };
}

const FILLER_OPENING_RE =
  /^\s*(great question|certainly|of course|sure[!,]|i'd be happy to|here is a |here's a |happy to help)/i;

function extractProseSnippets(source) {
  if (!source || typeof source !== "string") return [];
  const cleaned = source
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<CodeView[\s\S]*?\/>/g, " ")
    .replace(/<Diagram[\s\S]*?\/>/g, " ")
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, " ");
  const textParts = [];
  for (const match of cleaned.matchAll(/>([^<>{}]+)</g)) {
    const text = match[1].replace(/\s+/g, " ").trim();
    if (text.length >= 6) textParts.push(text);
  }
  for (const match of cleaned.matchAll(
    /(?:subtitle|description|summary|caption|detail|text)\s*=\s*"([^"]+)"/g,
  )) {
    const text = match[1].replace(/\s+/g, " ").trim();
    if (text.length >= 6) textParts.push(text);
  }
  return textParts;
}

export function countProseIssues(texts) {
  let emDashes = 0;
  let enDashes = 0;
  let proseSemicolons = 0;
  let fillerOpenings = 0;
  for (const raw of texts) {
    if (!raw || typeof raw !== "string") continue;
    const snippets = raw.includes("<") ? extractProseSnippets(raw) : [raw];
    for (const snippet of snippets) {
      const emMatches = snippet.match(/—/g);
      if (emMatches) emDashes += emMatches.length;
      const enMatches = snippet.match(/–/g);
      if (enMatches) enDashes += enMatches.length;
      const semiText = snippet.replace(/&[a-z#0-9]+;/gi, "");
      const semiMatches = semiText.match(/[a-z0-9]\s*;\s+[a-z]/gi);
      if (semiMatches) proseSemicolons += semiMatches.length;
      if (FILLER_OPENING_RE.test(snippet)) fillerOpenings += 1;
    }
  }
  return {
    total: emDashes + enDashes + proseSemicolons + fillerOpenings,
    emDashes,
    enDashes,
    proseSemicolons,
    fillerOpenings,
  };
}

const DICTATION_PROSE_RE =
  /\b(?:i(?:'ve| have)\s+(?:decided|chosen|selected|finalized|picked)|i\s+(?:chose|selected|picked|finalized)|we(?:'ve| have)\s+(?:decided|chosen|finalized)|going\s+ahead\s+with|decision\s+is\s+final|already\s+decided\s+to)\b/i;

export function findDictationProse(texts) {
  const hits = [];
  for (const raw of texts) {
    if (!raw || typeof raw !== "string") continue;
    const snippets = raw.includes("<") ? extractProseSnippets(raw) : [raw];
    for (const snippet of snippets) {
      if (DICTATION_PROSE_RE.test(snippet)) {
        hits.push(snippet.slice(0, 180));
      }
    }
  }
  return hits;
}

const RETRY_TOOLS = new Set([
  "create_artifact",
  "update_artifact",
  "create_collection",
  "update_collection",
  "shell",
  "Bash",
  "run_command",
]);

export function countCompileRetries(turns) {
  let retries = 0;
  for (const turn of turns) {
    if (!turn) continue;
    for (const entry of turn.toolTrace) {
      if (entry.isError && RETRY_TOOLS.has(entry.tool)) {
        retries += 1;
      }
    }
  }
  return retries;
}

export function countCompilerWarnings(turns) {
  let total = 0;
  for (const turn of turns) {
    if (!turn) continue;
    for (const entry of turn.toolTrace) {
      total += entry.warnings?.length ?? entry.warningCount ?? 0;
    }
  }
  return total;
}

export function countV2Churn(artifacts, expectedRevision = 1) {
  let churn = 0;
  for (const artifact of artifacts ?? []) {
    if (!artifact || artifact.kind === "url") continue;
    const rev = Number(artifact.currentRevision ?? 1);
    if (rev > expectedRevision) {
      churn += rev - expectedRevision;
    }
  }
  return churn;
}

const REMOVED_PAIR_CLI_RE =
  /\bpair\s+(guide|start|build|publish|read|agreed|progress|propose|plan|phase|reply|pause|close|status|diff)\b/i;

function extractShellCommandText(entry) {
  const args = entry?.arguments;
  if (!isObject(args)) return "";
  if (typeof args.command === "string") return args.command;
  if (typeof args.CommandLine === "string") return args.CommandLine;
  return "";
}

export function findRemovedPairCliCalls(turns) {
  const matched = [];
  for (const turn of turns) {
    if (!turn) continue;
    for (const entry of turn.toolTrace) {
      const cmd = extractShellCommandText(entry);
      if (cmd && REMOVED_PAIR_CLI_RE.test(cmd)) {
        matched.push(cmd.slice(0, 200));
      }
    }
  }
  return matched;
}
