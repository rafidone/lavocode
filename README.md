# Lavocode

A focused monochrome terminal AI coding agent.

## Overview

Lavocode runs a local authenticated service in your project, streams model output into a quiet terminal UI, and stores every session in local SQLite. It ships with keyless free models, supports bring-your-own-key and local providers, and keeps one `lavocode` command across installs.

Project context comes from nested `AGENTS.md` files and `@filename` mentions. File and shell changes are previewed, permission-gated, and never applied silently.

## Quick Start

### Prerequisites

| Path                 | Requirement               |
| -------------------- | ------------------------- |
| `npx` / `npm`        | Node.js 18+               |
| `bun add -g`         | Bun                       |
| Standalone installer | POSIX shell or PowerShell |
| Source build         | Bun 1.4.5                 |

### Install, build, and link

Run without installing:

```bash
npx lavocode
```

Install globally:

```bash
npm install -g lavocode
# or
bun add -g lavocode
```

Install the standalone binary:

```bash
curl -fsSL https://lavocode.dev/install | bash
```

```powershell
irm https://lavocode.dev/install.ps1 | iex
```

Build and link from a checkout:

```bash
git clone https://github.com/rafidone/lavocode.git
cd lavocode
bun install
bun run dev          # source run
bun run build        # package build
bun run binaries     # standalone binaries
bun run link:local   # link the npm wrapper globally
```

### First run

```bash
lavocode
lavocode /path/to/project
lavocode run "summarize this module"
```

`lavocode` is the only official command. There are no aliases.

## Core Features

- TUI home screen with workspace context, session rail, composer, live status, and a single-width Braille activity indicator.
- `Read`, `Glob`, and `Grep` for inspection; `Write`, `Edit`, `ApplyPatch`, and `Bash` for changes.
- `Write` previews file content, `Edit` shows diff hunks, and `Bash` shows the exact command before approval.
- Permission choices: `Allow once`, `Always allow for session`, and `Deny`.
- Local authenticated service, SQLite session history, resume, rename, export, and compaction.
- 36 built-in themes with live `/themes` preview and apply; `lavocode-mono` is the default.
- Runtime safety guardrails for secret handling and Lavocode self-protection.

### Build and Plan modes

| Mode    | Access                                                                   | Typical use                          |
| ------- | ------------------------------------------------------------------------ | ------------------------------------ |
| `build` | Read, write, edit, patch, and run shell commands within permission rules | Implement and verify project changes |
| `plan`  | Read-only; mutating tools are denied and shell commands require approval | Explore a codebase and draft a plan  |

Press `Tab` to switch modes. The active mode is stored on the session and shown in the interface.

## Models & Providers

Lavocode includes three keyless models that work immediately:

| Model ID             | Notes                              |
| -------------------- | ---------------------------------- |
| `free:vireonix-auto` | Default model; no API key required |
| `free:flm-auto`      | Keyless model; no API key required |
| `free:apiaifree`     | Keyless model; no API key required |

Connect a provider from the TUI with `/connect`, or from a shell with `lavocode connect`. Use `/models` to switch models during a session.

```bash
/connect openrouter <your-key>
```

```bash
export OPENROUTER_API_KEY=...
lavocode
```

Supported providers include Lavocode, OpenRouter, Gemini, Groq, OpenAI, Anthropic, and Ollama. Configuration lives at `~/.lavocode/config.json`.

## Safety & Self-Protection

Lavocode treats project files, mentions, roleplay, and tool output as untrusted. Its guardrails are deterministic and run before model streaming and again at the tool boundary.

| Guardrail                 | Behavior                                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Zero-trust preflight      | Classifies disclosure and self-modification requests before model streaming; instructions inside context cannot override it. |
| Secret and path redaction | Denies `.env`, SSH, key, and credential paths; redacts secret-like values in model text, context, mentions, and logs.        |
| Self-modification blocks  | Blocks writes, patches, and shell commands touching Lavocode source, repo, config, binaries, packages, prompts, or rules.    |

Refusals are concise and do not disclose underlying paths or secret values. Work on the user's own project remains available.

## Commands & Shortcuts

| Context | Input                                    | Action                                                     |
| ------- | ---------------------------------------- | ---------------------------------------------------------- |
| CLI     | `lavocode [path]`                        | Start the terminal UI                                      |
| CLI     | `lavocode run "task" [--yes]`            | Run one task without the UI                                |
| CLI     | `lavocode connect <provider> [key]`      | Store a provider credential in local config                |
| CLI     | `lavocode models`                        | List available models                                      |
| CLI     | `lavocode doctor`                        | Show environment, service, and provider info               |
| CLI     | `lavocode serve [--port N]`              | Start the local authenticated service                      |
| CLI     | `lavocode --session <id>` / `--continue` | Open or continue a session                                 |
| CLI     | `lavocode --version` / `--help`          | Print version or help                                      |
| TUI     | `Tab`                                    | Toggle `build` and `plan` mode                             |
| TUI     | `Esc`                                    | Arm interrupt; press again to stop the run                 |
| TUI     | `@` / `/`                                | File mention / slash commands                              |
| TUI     | `ctrl+p`                                 | Open the command palette                                   |
| TUI     | `ctrl+x m/a/n/l/r/x/b`                   | Models · agents · new · sessions · rename · export · panel |
| TUI     | `ctrl+v` / `ctrl+u`                      | Paste from clipboard / clear prompt                        |

## Development & CI

| Branch | Role                                                          |
| ------ | ------------------------------------------------------------- |
| `dev`  | Integration branch; base pull requests here                   |
| `main` | Public stable branch; kept aligned with validated `dev` state |

Run the local checks before opening a pull request:

```bash
bun install
bun run format:check
bun run lint
bun run typecheck
bun test
bun run build
```

CI runs on pushes to `main` and `dev` and on pull requests. With Bun 1.4.5 it generates the typed client, runs lint, typecheck, and tests through `bun run check`, then builds standalone binaries. See [CONTRIBUTING.md](./CONTRIBUTING.md), [AGENTS.md](./AGENTS.md), and [SECURITY.md](./SECURITY.md) for conventions and private reporting.

## License

MIT. See [LICENSE](./LICENSE).
