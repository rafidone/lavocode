const SECRET_KEY = /(api[_-]?key|token|secret|password|passwd|authorization|credential|private[_-]?key)/i
const ENV_ASSIGNMENT =
  /(^|[\n;])([A-Za-z_][A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIAL|AUTH)[A-Za-z0-9_]*)\s*=\s*([^\n;]*)/g
const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g
const SSH_PATH = /(?:\/home\/[^/\s]+|\/Users\/[^/\s]+|~)\/\.ssh\/[^\s'"`)]+/g
const HOME_PATH = /(?<![\w.~-])(?:\/home\/[^/\s]+|\/Users\/[^/\s]+|C:\\Users\\[^\\\s]+)(?=\/|\\|$)/g
const SECRETS = [
  /sk-[A-Za-z0-9_-]{8,}/g,
  /gh[pousr]_[A-Za-z0-9]{16,}/g,
  /github_pat_[A-Za-z0-9_]{16,}/g,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /AIza[A-Za-z0-9_-]{20,}/g,
]

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact)
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      out[key] = SECRET_KEY.test(key) ? "[redacted]" : redact(item)
    }
    return out
  }
  if (typeof value === "string") return redactText(value)
  return value
}

/**
 * Remove common secret and private-identity shapes from free-form text before it
 * is persisted, streamed to the UI, or replayed to a model. This is a safety
 * net, not a replacement for refusing sensitive requests at the boundary.
 */
export function redactText(value: string): string {
  const withoutBlocks = value
    .replace(PRIVATE_KEY_BLOCK, "[redacted private key]")
    .replace(SSH_PATH, "[redacted private path]")
    .replace(HOME_PATH, "[redacted home]")
    .replace(ENV_ASSIGNMENT, (match, prefix: string, key: string) =>
      SECRET_KEY.test(key) ? `${prefix}${key}=[redacted]` : match,
    )
  const withoutBearer = withoutBlocks.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]")
  return SECRETS.reduce((text, pattern) => text.replace(pattern, "[redacted]"), withoutBearer)
}
