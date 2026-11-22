import type { Mode } from "@lavocode/schema"

export type AgentDefinition = {
  id: string
  name: string
  mode: Mode
  system: string
}

const RULES = `Answer conversational prompts directly and only call tools when the request needs file, shell, or project access. Work in small verifiable steps. Prefer reading before editing. Never invent file paths or APIs. Report exact paths and commands when relevant.`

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
