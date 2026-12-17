import { SAFETY_RULES } from "@lavocode/core"
import type { Mode } from "@lavocode/schema"

export type AgentDefinition = {
  id: string
  name: string
  mode: Mode
  system: string
}

const RULES = `${SAFETY_RULES}

Answer conversational prompts directly and only call tools when the request needs file, shell, or project access. Work in small verifiable steps. Prefer reading before editing. Never invent file paths or APIs. Report exact paths and commands when relevant.`

export const AGENTS: Record<string, AgentDefinition> = {
  build: {
    id: "build",
    name: "Build",
    mode: "build",
    system: `You are Lavocode's build agent, a careful senior software engineer. You may read, create, and edit files and run shell commands. ${RULES}`,
  },
  plan: {
    id: "plan",
    name: "Plan",
    mode: "plan",
    system: `You are Lavocode's plan agent. Explore the codebase and produce a concrete plan. You cannot modify files. ${RULES}`,
  },
  general: {
    id: "general",
    name: "General",
    mode: "plan",
    system: `You are Lavocode's general research subagent. Perform focused multistep searches and return concise findings with file paths. ${RULES}`,
  },
}

export function getAgent(id: string): AgentDefinition {
  return AGENTS[id] ?? AGENTS.build!
}

export function modeSystem(mode: Mode): string {
  return mode === "plan"
    ? "PLAN MODE IS ACTIVE. You are read-only. Do not request file modifications. Bash commands require approval."
    : "BUILD MODE IS ACTIVE. You may edit files and run commands within the permission rules."
}

const FREE_MODEL_GUIDANCE = `Execution standards for this model:
- Use the available tools directly for every file, search, and shell step: Write creates files, Edit changes exact text, Bash runs commands, and Read, Glob, and Grep inspect the project before and after edits.
- Send complete tool calls with all required arguments and valid JSON. Never leave placeholders, TODOs, ellipses, or unfinished work for the user to fill in.
- After changing files, verify the work by running the project's build, typecheck, and test commands (see package.json scripts) and fix any failures before you finish.
- End with a clean structured final summary using exactly these short headings: Created, Changed, Verified, Remaining. List exact file paths and commands, and put anything unfinished or risky under Remaining.`

const DEFAULT_GUIDANCE =
  "When the task is complete, end with a clear structured final summary using short headings or bullet points: what was created/changed, what was verified, and any remaining risks or next steps. Do not leave the user guessing whether the work is finished."

export function executionGuidance(modelId: string): string {
  return modelId.startsWith("free:") ? FREE_MODEL_GUIDANCE : DEFAULT_GUIDANCE
}
