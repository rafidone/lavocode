# Lavocode

An open-source monochrome terminal AI coding agent.

---

## Overview

Lavocode starts a local authenticated service in your project, streams model output into a quiet terminal UI, and keeps every session in local SQLite. It uses a free built-in gateway by default and can switch to bring-your-own-key or local providers without changing the agent loop.

`build` mode can read, edit, and run commands. `plan` mode is read-only. Mutations and shell commands pass through granular permissions before they execute, and project instructions are discovered from `AGENTS.md` at startup.

## Quick Start

Run it immediately, with no installation:

```bash
npx lavocode
```

Install globally with npm or Bun:

```bash
npm install -g lavocode
bun add -g lavocode
```

Install the standalone binary:

```bash
curl -fsSL https://lavocode.dev/install | bash
```

```powershell
irm https://lavocode.dev/install.ps1 | iex
```

`lavocode` is the single official command. There are no aliases.

## Key Capabilities

- Muted monochrome terminal interface with a smooth single-width Braille activity spinner, live status, and a tool trail for every model action. No ticking elapsed timer or synthetic step spam.
- `build` mode by default for full-access coding, `plan` mode for read-only exploration with `Tab`, and `@general <task>` for the multistep research subagent.
- Built-in tools: `Read`, `Edit`, `Write`, `Grep`, `Glob`, `Bash`, and `Task`, gated by `Allow once`, `Always allow for session`, and `Deny`.
- `@filename` mentions attach project files to the prompt, and `AGENTS.md` files are discovered from the project root and nested directories.

## AI Providers & Configuration

| Access                 | Provider   | Config ID    | API key                    | Notes                                                                                                                                                                                                                              |
| ---------------------- | ---------- | ------------ | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Built-in free (no key) | Free       | `free`       | No                         | Default `free:vireonix-auto`; also `free:flm-auto` and `free:apiaifree` (no API key required)                                                                                                                                      |
| BYOK / free            | OpenRouter | `openrouter` | Yes (`OPENROUTER_API_KEY`) | `openrouter:nvidia/nemotron-3-ultra-550b-a55b:free`, `nvidia/nemotron-3.5-lightning:free`, `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`, `google/gemma-4-31b-it:free`, `google/gemma-4-26b-a4b-it:free`, plus paid models. |
| Built-in free gateway  | Lavocode   | `lavocode`   | No                         | Fallback gateway model `lavocode/free-default`                                                                                                                                                                                     |
| BYOK                   | Gemini     | `gemini`     | Yes                        | Gemini 2.5 Pro and Flash with tool calls                                                                                                                                                                                           |
| BYOK                   | Groq       | `groq`       | Yes                        | Fast OpenAI-compatible inference                                                                                                                                                                                                   |
| BYOK                   | OpenAI     | `openai`     | Yes                        | GPT-4.1, GPT-4o, and o3-mini                                                                                                                                                                                                       |
| BYOK                   | Anthropic  | `anthropic`  | Yes                        | Claude Sonnet 4 and Claude 3.7 Sonnet                                                                                                                                                                                              |
| Local                  | Ollama     | `ollama`     | No                         | Only installed, tool-capable models are listed                                                                                                                                                                                     |

Lavocode works immediately with built-in free models and no configuration. Connect OpenRouter or another provider from the TUI with `/connect openrouter <your-key>` (or set `OPENROUTER_API_KEY` before launch). Configuration lives at `~/.lavocode/config.json`.

```json
{
  "version": 1,
  "defaultModel": "free:vireonix-auto",
  "theme": "lavocode-mono",
  "providers": {
    "lavocode": { "enabled": true },
    "openrouter": { "enabled": true, "apiKey": "${env:OPENROUTER_API_KEY}" },
    "ollama": { "enabled": true, "baseURL": "${env:OLLAMA_BASE_URL}" }
  }
}
```

## CLI Commands & Keybindings

| Command                             | Purpose                                                        |
| ----------------------------------- | -------------------------------------------------------------- |
| `lavocode [path]`                   | Start the terminal UI in the current or given directory        |
| `lavocode run "task" [--yes]`       | Run one task without the UI; `--yes` auto-approves permissions |
| `lavocode connect <provider> [key]` | Store a provider API key in local config                       |
| `lavocode models`                   | List available models from connected providers                 |
| `lavocode doctor`                   | Show version, home paths, service state, and providers         |
| `lavocode serve [--port N]`         | Start the local authenticated service                          |

| Key   | Action                                                   |
| ----- | -------------------------------------------------------- |
| `Tab` | Toggle between `build` and `plan` mode                   |
| `Esc` | Interrupt the active run                                 |
| `@`   | Search project files and insert a mention                |
| `/`   | Start slash commands: `/models`, `/connect`, and `/help` |

## Architecture & Contributing / License

Lavocode is a Bun and TypeScript monorepo with a strict dependency direction:

- `packages/schema` defines shared contracts and validation.
- `packages/core`, `packages/tools`, `packages/providers`, and `packages/theme` implement state, permissions, tools, model access, and the monochrome design system.
- `packages/protocol`, `packages/server`, and `packages/client` provide the local service and generated typed client.
- `packages/cli` and `packages/tui` provide the command-line entry point and terminal interface.
- `services/gateway` is the Cloudflare Worker for free model access.
- `scripts/` and `npm/` contain binary builds, installers, release tooling, and the npm wrapper.

MIT licensed. See [LICENSE](./LICENSE). Development guidance lives in [CONTRIBUTING.md](./CONTRIBUTING.md) and [AGENTS.md](./AGENTS.md).
