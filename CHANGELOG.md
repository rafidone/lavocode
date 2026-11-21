# Changelog

All notable changes to Lavocode will be documented here.

## 0.0.0-dev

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
