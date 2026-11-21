import { redact } from "./redact.js"

export type LogLevel = "debug" | "info" | "warn" | "error"

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }

export function createLogger(namespace: string, level: LogLevel = "info") {
  const log = (name: LogLevel, message: string, fields: Record<string, unknown> = {}) => {
    if (LEVELS[name] < LEVELS[level]) return
    const line = JSON.stringify({
      time: new Date().toISOString(),
      level: name,
      namespace,
      message,
      ...(redact(fields) as Record<string, unknown>),
    })
    if (name === "error") console.error(line)
    else console.log(line)
  }
  return {
    debug: (message: string, fields?: Record<string, unknown>) => log("debug", message, fields),
    info: (message: string, fields?: Record<string, unknown>) => log("info", message, fields),
    warn: (message: string, fields?: Record<string, unknown>) => log("warn", message, fields),
    error: (message: string, fields?: Record<string, unknown>) => log("error", message, fields),
  }
}

export type Logger = ReturnType<typeof createLogger>
