import type { Config, PermissionDecision, PermissionRequest, ToolId } from "@lavocode/schema"
import { matchGlob } from "@lavocode/util"
import { isReadOnlyCommand, isSelfModificationPattern } from "../safety.js"
import type { SessionStore } from "../session/store.js"

const MUTATING_TOOLS: ToolId[] = ["write", "edit", "apply_patch"]
const DESTRUCTIVE = /(^|[\s(])(rm|rmdir|mkfs|dd|shutdown|reboot)(\s|$|\))/i

export const PLAN_MODE_DENIAL =
  "Plan mode is read-only. I can explain the plan and suggest the next steps; switch to Build mode (Tab) to apply changes or run state-changing commands."

export function toolPattern(tool: ToolId, args: Record<string, unknown>): string {
  if (tool === "bash") {
    const command = String(args.command ?? "").trim()
    return `bash(${command})`
  }
  const path = args.path ?? args.file ?? args.filePath
  return path ? `${tool}(${String(path)})` : tool
}

function bashCommand(pattern: string): string {
  return pattern
    .replace(/^bash\(/, "")
    .replace(/\)$/, "")
    .replace(/\s+in\s+[^\s)]+$/, "")
}

/** Hard deny for every mutation in Plan mode, regardless of config rules or grants. */
export function planModeDenies(tool: ToolId, pattern: string): boolean {
  if (MUTATING_TOOLS.includes(tool)) return true
  if (tool === "bash") return !isReadOnlyCommand(bashCommand(pattern))
  return false
}

function matchingRule(config: Config, pattern: string): PermissionDecision | undefined {
  const permissions = config.permissions as Record<string, unknown>
  const rules: Record<string, PermissionDecision> = {}
  for (const [key, value] of Object.entries(permissions)) {
    if (key === "default" || key === "rules") continue
    if (value === "allow" || value === "ask" || value === "deny") rules[key] = value
  }
  const nested = permissions.rules as Record<string, PermissionDecision> | undefined
  if (nested) Object.assign(rules, nested)
  let result: PermissionDecision | undefined
  for (const [rule, decision] of Object.entries(rules)) {
    if (rule === pattern || matchGlob(rule, pattern) || pattern.startsWith(`${rule}(`)) result = decision
  }
  return result
}

function configDecision(config: Config, pattern: string, tool: ToolId): PermissionDecision | undefined {
  const matched = matchingRule(config, pattern)
  if (matched) return matched
  if (DESTRUCTIVE.test(String(pattern))) return "deny"
  if (tool === "read" || tool === "grep" || tool === "glob") return "allow"
  return (config.permissions.default as PermissionDecision | undefined) ?? "ask"
}

export function evaluatePermission(
  config: Config,
  store: SessionStore,
  request: Pick<PermissionRequest, "sessionId" | "tool" | "pattern">,
  mode: "build" | "plan" = "build",
): PermissionDecision {
  if (isSelfModificationPattern(request.tool, request.pattern)) return "deny"
  if (request.tool === "bash" && DESTRUCTIVE.test(request.pattern)) return "deny"
  if (mode === "plan") {
    if (planModeDenies(request.tool, request.pattern)) return "deny"
    const rule = matchingRule(config, request.pattern)
    if (rule) return rule
    // Read-only inspection tools (including read-only bash and research tasks)
    // are safe by default in Plan mode; every mutation was denied above.
    return "allow"
  }
  if (store.hasGrant(request.sessionId, request.pattern)) return "allow"
  return configDecision(config, request.pattern, request.tool) ?? "ask"
}

export function permissionReason(decision: PermissionDecision, pattern: string): string {
  if (decision === "deny") return `Blocked by permission rule: ${pattern}`
  if (decision === "ask") return `Requires approval: ${pattern}`
  return `Allowed by permission rule: ${pattern}`
}
