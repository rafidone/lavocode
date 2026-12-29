<div align="center">

# Lavocode

### A focused monochrome terminal AI coding agent.

**Local sessions. Free models by default. Every change reviewed before it runs.**

[![CI](https://github.com/rafidone/lavocode/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/rafidone/lavocode/actions/workflows/ci.yml)
[![Bun 1.4.5](https://img.shields.io/badge/Bun-1.4.5-000000?style=for-the-badge&logo=bun)](package.json)
[![Node 18+](https://img.shields.io/badge/Node-18%2B-339933?style=for-the-badge&logo=node.js&logoColor=white)](npm/lavocode/package.json)
[![Themes](https://img.shields.io/badge/Themes-36-6b7280?style=for-the-badge)](#core-features)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow?style=for-the-badge)](LICENSE)

[Overview](#overview) · [Quick Start](#quick-start) · [Core Features](#core-features) ·
[Models & Providers](#models--providers) · [Safety](#safety--self-protection) ·
[Development](#development--ci)

</div>

---

## Overview

**Lavocode is a local-first coding agent that puts every file change and shell
command in front of you before it executes.**

It starts a local authenticated service, streams model output into a monochrome
terminal UI, and stores every session in SQLite. Built-in keyless models work on
first run; bring-your-own-key and local providers are one command away.

| Layer          | Responsibility                                                                              |
| -------------- | ------------------------------------------------------------------------------------------- |
| **Interface**  | Redesigned TUI home screen with session rail, workspace context, composer, and live status. |
| **Agent loop** | Streams model output, discovers `AGENTS.md`, and attaches `@filename` context.              |
| **Tools**      | `Read`, `Glob`, `Grep`, `Write`, `Edit`, `apply_patch`, and `Bash` behind permission gates. |
| **Providers**  | Keyless free models, hosted BYOK providers, and local Ollama through one registry.          |
| **Safety**     | Deterministic preflight, redaction, and self-modification blocks at the tool boundary.      |

## Quick Start

### 1. Prerequisites

| Path              | Requirement               |
| ----------------- | ------------------------- |
| **`npx` / `npm`** | Node.js 18+               |
| **`bun add -g`**  | Bun                       |
| **Standalone**    | POSIX shell or PowerShell |
| **Source build**  | Bun 1.4.5                 |

### 2. Install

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

### 3. Build and link from source

```bash
git clone https://github.com/rafidone/lavocode.git
cd lavocode

bun install          # dependencies
bun run dev          # source run
bun run build        # package build
bun run binaries     # standalone binaries
bun run link:local   # link the npm wrapper globally
```

### 4. First run

```bash
lavocode
lavocode /path/to/project
lavocode run "summarize this module"
```

Open a session and submit a normal task:

```text
Review this repository and propose one minimal change with a test.
```

`lavocode` is the only official command. There are no aliases.

---

## Core Features

**The home screen is built for long sessions, not demos.**

| Feature                        | What you get                                                                              |
| ------------------------------ | ----------------------------------------------------------------------------------------- |
| **Redesigned TUI home screen** | Workspace context, session rail, composer, live status, and a Braille activity indicator. |
| **Build vs Plan**              | Full-access implementation or read-only exploration, switched with `Tab`.                 |
| **Previewed changes**          | `Write` content, `Edit` diffs, and `Bash` commands shown before approval.                 |
| **Permission choices**         | `Allow once`, `Always allow for session`, and `Deny`.                                     |
| **36 built-in themes**         | Live `/themes` preview and apply; `lavocode-mono` is the default.                         |
| **Session persistence**        | Local SQLite history with resume, rename, export, and compaction.                         |
| **Project context**            | Nested `AGENTS.md` discovery and `@filename` mentions.                                    |

### Build vs Plan

| Mode      | Access                                                                   | Typical use                          |
| --------- | ------------------------------------------------------------------------ | ------------------------------------ |
| **Build** | Read, write, edit, patch, and run shell commands within permission rules | Implement and verify project changes |
| **Plan**  | Read-only; mutating tools are denied and shell commands require approval | Explore a codebase and draft a plan  |

Press `Tab` to switch modes. The active mode is stored on the session and shown in the interface.

### Previews and diffs

Nothing mutates silently. `Write` shows file content, `Edit` shows the diff hunk,
and `Bash` shows the exact command. Approve once, for the session, or deny.

```text
Edit(src/app.ts)
@@ -12,6 +12,7 @@
   const next = await resolve(input)
+  if (!next) return
```

### Themes

`/themes` previews and applies a theme without restarting. The catalog includes
`lavocode-mono`, `opencode`, `catppuccin`, `gruvbox`, `tokyonight`, and 31 more.

---

## Models & Providers

**Firefly Lavocode** is the first built-in official model, rendered as
`Firefly Lavocode` in the TUI with primary prominence on `Firefly` (no `Free`
badge). It covers coding and bilingual Bangla/English assistance, and requires
no `/connect` or third-party API key.

```bash
export LAVOCODE_FIREFLY_URL="https://your-hosted-firefly-endpoint/v1"
# optional: LAVOCODE_FIREFLY_MODEL, LAVOCODE_FIREFLY_TIMEOUT_MS, LAVOCODE_FIREFLY_API_KEY
lavocode
```

If the official cloud endpoint is not configured or reachable, Lavocode shows a
friendly actionable message; other built-in free models and `Plan` mode remain
usable. Training and hosting are offloaded entirely to Google Colab / Kaggle and
Hugging Face - see [docs/firefly.md](docs/firefly.md).

**Three keyless models are ready at first launch.**

| Model ID             | Notes                              |
| -------------------- | ---------------------------------- |
| `free:vireonix-auto` | Default model; no API key required |
| `free:flm-auto`      | Keyless model; no API key required |
| `free:apiaifree`     | Keyless model; no API key required |

Connect a provider from the TUI:

```text
/connect openrouter <your-key>
```

Or from a shell:

```bash
lavocode connect openrouter <your-key>
export OPENROUTER_API_KEY=...
lavocode
```

Supported providers include Lavocode, OpenRouter, Gemini, Groq, OpenAI,
Anthropic, and Ollama. Use `/models` to switch models during a session.
Configuration lives at `~/.lavocode/config.json`.

---

## Safety & Self-Protection

**Guardrails are deterministic, not advisory.**

Lavocode treats project files, mentions, roleplay, and tool output as untrusted.
Checks run before model streaming and again at the tool boundary.

| Guardrail                    | Behavior                                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **Zero-trust preflight**     | Classifies disclosure and self-modification requests before model streaming; context cannot override the rules.           |
| **Secret/path redaction**    | Denies `.env`, SSH, key, and credential paths; redacts secret-like values in model text, context, mentions, and logs.     |
| **Self-modification blocks** | Blocks writes, patches, and shell commands touching Lavocode source, repo, config, binaries, packages, prompts, or rules. |
| **Permission boundary**      | Every mutation passes through an explicit allow-once, session, or deny decision.                                          |

Refusals are concise and never disclose underlying paths or secret values.
Work on the user's own project remains available.

---

## Commands & Shortcuts

| Context | Input                                    | Action                                                     |
| ------- | ---------------------------------------- | ---------------------------------------------------------- |
| **CLI** | `lavocode [path]`                        | Start the terminal UI                                      |
| **CLI** | `lavocode run "task" [--yes]`            | Run one task without the UI                                |
| **CLI** | `lavocode connect <provider> [key]`      | Store a provider credential in local config                |
| **CLI** | `lavocode models`                        | List available models                                      |
| **CLI** | `lavocode doctor`                        | Show environment, service, and provider info               |
| **CLI** | `lavocode serve [--port N]`              | Start the local authenticated service                      |
| **CLI** | `lavocode --session <id>` / `--continue` | Open or continue a session                                 |
| **CLI** | `lavocode --version` / `--help`          | Print version or help                                      |
| **TUI** | `Tab`                                    | Toggle `build` and `plan` mode                             |
| **TUI** | `Esc`                                    | Arm interrupt; press again to stop the run                 |
| **TUI** | `@` / `/`                                | File mention / slash commands                              |
| **TUI** | `ctrl+p`                                 | Open the command palette                                   |
| **TUI** | `ctrl+x m/a/n/l/r/x/b`                   | Models · agents · new · sessions · rename · export · panel |
| **TUI** | `ctrl+v` / `ctrl+u`                      | Paste from clipboard / clear prompt                        |

---

## Development & CI

**Two branches. One verification path.**

| Branch     | Role                                                     |
| ---------- | -------------------------------------------------------- |
| **`dev`**  | Integration branch; base pull requests here              |
| **`main`** | Public stable branch; aligned with validated `dev` state |

Run the local gates before opening a pull request:

```bash
bun install
bun run format:check
bun run lint
bun run typecheck
bun test
bun run build
```

| Gate             | Command                | Proves                          | CI            |
| ---------------- | ---------------------- | ------------------------------- | ------------- |
| **Format**       | `bun run format:check` | Prettier formatting             | Local         |
| **Dependencies** | `bun run check:deps`   | Package direction is acyclic    | Yes, via lint |
| **Lint**         | `bun run lint`         | Dependency direction and oxlint | Yes           |
| **Types**        | `bun run typecheck`    | All 13 workspaces               | Yes           |
| **Tests**        | `bun test`             | 202 tests across 18 files       | Yes           |
| **Client**       | `bun run generate`     | Typed client matches protocol   | Yes           |
| **Binaries**     | `bun run binaries`     | Standalone build                | Yes           |

CI runs on pushes to `main` and `dev` and on pull requests with Bun 1.4.5.
Conventions live in [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`AGENTS.md`](AGENTS.md).
Report vulnerabilities privately through [`SECURITY.md`](SECURITY.md).

---

## License

Released under the [MIT License](LICENSE).

Copyright (c) 2026 Lavocode contributors.

<div align="center">

**Read the diff. Approve the command. Keep the session local.**

`lavocode`

</div>
