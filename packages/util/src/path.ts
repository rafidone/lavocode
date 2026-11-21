import { isAbsolute, relative, resolve, sep } from "node:path"

export function resolveWithin(root: string, input: string): string {
  const absoluteRoot = resolve(root)
  const candidate = isAbsolute(input) ? resolve(input) : resolve(absoluteRoot, input)
  const rel = relative(absoluteRoot, candidate)
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Path escapes workspace: ${input}`)
  }
  return candidate
}

export function isInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

export function toPosix(input: string): string {
  return input.split(sep).join("/")
}

export function globToRegExp(pattern: string): RegExp {
  let source = "^"
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        i++
        if (pattern[i + 1] === "/") {
          i++
          source += "(?:.*/)?"
        } else {
          source += ".*"
        }
      } else {
        source += "[^/]*"
      }
    } else if (char === "?") {
      source += "[^/]"
    } else if (char === "[") {
      const end = pattern.indexOf("]", i + 1)
      if (end === -1) {
        source += "\\["
      } else {
        const body = pattern.slice(i + 1, end).replaceAll("\\", "\\\\")
        source += `[${body}]`
        i = end
      }
    } else {
      source += (char ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    }
  }
  return new RegExp(`${source}$`)
}

export function matchGlob(pattern: string, value: string): boolean {
  return globToRegExp(pattern).test(toPosix(value))
}
