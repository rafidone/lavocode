import type { Config, PermissionDecision, PermissionRequest, ToolId } from "@lavocode/schema"
import { matchGlob } from "@lavocode/util"
import { isSelfModificationPattern } from "../safety.js"
import type { SessionStore } from "../session/store.js"

const MUTATING_TOOLS: ToolId[] = ["write", "edit", "apply_patch"]
const DESTRUCTIVE = /(^|[\s(])(rm|rmdir|mkfs|dd|shutdown|reboot)(\s|$|\))/i

export function toolPattern(tool: ToolId, args: Record<string, unknown>): string {
  if (tool === "bash") {
    const command = String(args.command ?? "").trim()
    return `bash(${command})`
  }
  const path = args.path ?? args.file ?? args.filePath
  return path ? `${tool}(${String(path)})` : tool
}

function configDecision(config: Config, pattern: string, tool: ToolId): PermissionDecision | undefined {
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
  if (result) return result
  if (DESTRUCTIVE.test(String(pattern))) return "deny"
  if (tool === "read" || tool === "grep" || tool === "glob") return "allow"
  return (permissions.default as PermissionDecision | undefined) ?? "ask"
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
    if (MUTATING_TOOLS.includes(request.tool)) return "deny"
    if (DESTRUCTIVE.test(request.pattern)) return "deny"
    if (request.tool === "bash") return "ask"
  }
  if (store.hasGrant(request.sessionId, request.pattern)) return "allow"
  return configDecision(config, request.pattern, request.tool) ?? "ask"
}

export function permissionReason(decision: PermissionDecision, pattern: string): string {
  if (decision === "deny") return `Blocked by permission rule: ${pattern}`
  if (decision === "ask") return `Requires approval: ${pattern}`
  return `Allowed by permission rule: ${pattern}`
}
