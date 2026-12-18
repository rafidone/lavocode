# Lavocode

A focused monochrome terminal AI coding agent.

## Overview

Lavocode runs a local authenticated service in your project, streams model output into a quiet terminal UI, and stores every session in local SQLite. It works with built-in free models by default and supports bring-your-own-key and local providers without changing the agent loop.

Project context comes from `AGENTS.md` files and `@filename` mentions. File and shell tools are previewed in the TUI and gated by permissions before they run.

## Quick Start

Run with no installation:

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

Start Lavocode in the current directory, or pass a project path:

```bash
lavocode
lavocode /path/to/project
```

`lavocode` is the only official command. There are no aliases.

## Core Features

- Monochrome TUI with a shared single-width Braille animation clock, live status, and a compact tool trail.
- `Write`, `Edit`, and `Bash` previews before execution; `Read`, `Glob`, and `Grep` for codebase inspection.
- Permission decisions with `Allow once`, `Always allow for session`, and `Deny`.
- Local authenticated service, SQLite session history, resume, rename, export, and compaction.
- `@filename` mentions and nested `AGENTS.md` discovery.
- Live theme switching with `/themes`.
- Runtime safety guardrails for sensitive data and Lavocode self-protection.

## Build and Plan Modes

| Mode    | Access                                                                   | Typical use                          |
| ------- | ------------------------------------------------------------------------ | ------------------------------------ |
| `build` | Read, write, edit, patch, and run shell commands within permission rules | Implement and verify project changes |
| `plan`  | Read-only; mutating tools are denied and shell commands require approval | Explore a codebase and draft a plan  |

Press `Tab` to switch modes. The active mode is applied to the session and shown in the interface.

## Models and Providers

Lavocode includes three keyless models that work immediately:

| Model ID             | Notes                              |
| -------------------- | ---------------------------------- |
| `free:vireonix-auto` | Default model; no API key required |
| `free:flm-auto`      | Keyless model; no API key required |
| `free:apiaifree`     | Keyless model; no API key required |

Connect other providers from the TUI with `/connect`, or set a provider key before launch:

```bash
/connect openrouter <your-key>
```

```bash
export OPENROUTER_API_KEY=...
lavocode
```

Supported providers include Lavocode, OpenRouter, Gemini, Groq, OpenAI, Anthropic, and Ollama. Use `/models` to switch models during a session. Configuration lives at `~/.lavocode/config.json`.

## Themes and TUI Previews

Use `/themes` to preview and apply a theme without restarting. The default theme is `lavocode-mono`; the interface uses semantic theme tokens only.

Before mutating tools run, the TUI shows a preview with the target path or command. Long-running work uses a 90-second stall guard, and interrupting an active run requires a second `Esc` confirmation.

## Safety and Self-Protection

Lavocode enforces two runtime rules for shared and public use:

- It refuses requests for personal information, private user data, credentials, API keys, tokens, `.env` secrets, SSH keys, private local paths, account details, and machine information.
- It blocks attempts to modify Lavocode itself, including its source, repository files, configuration, binaries, packages, and safety rules.

These rules are applied before model streaming and again at the tool boundary. Refusals are concise and do not disclose underlying paths or secret values. Ordinary work on the user's own project remains available.

## Commands

| Command                             | Purpose                                             |
| ----------------------------------- | --------------------------------------------------- |
| `lavocode [path]`                   | Start the terminal UI                               |
| `lavocode run "task" [--yes]`       | Run one task without the UI                         |
| `lavocode connect <provider> [key]` | Store a provider credential in local config         |
| `lavocode models`                   | List available models                               |
| `lavocode doctor`                   | Show environment, service, and provider diagnostics |
| `lavocode serve [--port N]`         | Start the local authenticated service               |
| `lavocode --version`                | Print the version                                   |
| `lavocode --help`                   | Print help                                          |

## Keyboard Shortcuts

| Key         | Action                                    |
| ----------- | ----------------------------------------- |
| `Tab`       | Toggle `build` and `plan` mode            |
| `Esc`       | Arm the interrupt confirmation            |
| `Esc` again | Interrupt the active run                  |
| `@`         | Search project files and insert a mention |
| `/`         | Open slash commands                       |
| `ctrl+p`    | Open the command palette                  |
| `ctrl+x m`  | Switch model                              |
| `ctrl+x n`  | Start a new session                       |
| `ctrl+v`    | Paste from the system clipboard           |
| `ctrl+u`    | Clear the prompt input                    |

## Contributing

Development guidance lives in [CONTRIBUTING.md](./CONTRIBUTING.md). Repository conventions live in [AGENTS.md](./AGENTS.md). Security reports should be sent privately as described in [SECURITY.md](./SECURITY.md).

```bash
bun install
bun run dev
bun run check
```

Base pull requests on the `dev` branch.

## License

MIT. See [LICENSE](./LICENSE).
