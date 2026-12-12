# @ryansaxe/pair-wake

Agent CLI session registration, multi-agent terminal messaging, CLI spawning,
and wake delivery for pair 1.0.

## Capabilities

- Registers running agent sessions and prunes dead PIDs in the local registry.
- Wakes running agent CLIs over Unix sockets or CLI adapters (`claude-code`,
  `codex`, `antigravity`, `opencode`, `pi`, `copilot`, `generic`).
- Delegates `list`, `register`, `message`, `spawn`, and `wake` to an optional
  external `wake.provider` command configured in `$PAIR_CONFIG_DIR/config.json`
  (protocol v1 JSON stdin/stdout, falling back on exit code `64` or
  `{"unsupported": true}`).
- Enforces `PAIR_WAKE=off` before invoking any adapter or provider.
