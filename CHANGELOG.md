# Changelog

All notable changes to Lavocode will be documented here.

## 1.4.5

Initial public release.

- Unified version sources at `1.4.5` and added `bun run check:version` to `check` and CI.
- GitHub Release workflow packages five platform archives plus `SHA256SUMS`; npm publishing stays manual.
- Repository foundation and architecture contracts.
- Added the monochrome TUI with Ping-Pong Nucleus, elapsed timer, tool trail, mode switching, and permission prompts.
- Added the local authenticated service, typed client, provider adapters, tools, and SQLite session store.
- Added installers, standalone binary builds, npm platform packages, release packaging, and CI/release workflows.
- Hardened tool-call streaming, permission isolation, project config trust boundaries, config updates, and event replay.
- Added `npx` execution, local npm linking, and wrapper fallbacks to compiled binaries or Bun sources.
- Added `@filename` mention search and file-context expansion for prompts.
- Wired `@general <task>` to the built-in research subagent.
- Fixed TUI package bundling by externalizing non-current OpenTUI platform packages.
- Fixed OpenTUI orphan text errors in conditional TUI states and added render smoke tests.
- Reworked the TUI with OpenCode-style structured blocks, wide session panel, command palette, model/connect/resume overlays, Markdown export, context and permission viewers, and a working prompt textarea with Enter to send, Shift+Enter for newline, Tab for build/plan, Esc to interrupt, `@` mentions, `/` or Ctrl+P for commands, and Ctrl+C to exit.
- Wired `/help`, `/models`, `/connect`, `/clear`, `/resume`, `/export`, `/context`, and `/permissions` end-to-end through the typed client, protocol, and local service.
- Added provider preflight checks, actionable gateway/BYOK/Ollama error messages, live-only event replay, usage events, and token metadata in assistant blocks.
- Verified the built binary interactively in a real PTY with isolated configuration.
- Added typed session list filtering (including subagent visibility), rename, and delete routes to the client and service.
- Added built-in agent and scoped shell endpoints with permission checks, secret redaction, and capped output.
- Rejects overlapping session prompts with HTTP 409 while keeping interrupt and clear available.
- Refreshes models on connect, persists the selected default model, and forwards `--session`/`--continue` to the TUI launcher.
- Added `reasoning.delta` events for provider reasoning chunks without changing existing event shapes.
