import { rename } from "node:fs/promises"
import { Config, type Config as ConfigType, defaultConfig } from "@lavocode/schema"
import { paths } from "./paths.js"

function interpolate(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(/\$\{env:([A-Z0-9_]+)\}/g, (_, name: string) => process.env[name] ?? "")
  }
  if (Array.isArray(value)) return value.map(interpolate)
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) out[key] = interpolate(item)
    return out
  }
  return value
}

function merge(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  const out = { ...base }
  for (const [key, value] of Object.entries(override)) {
    const existing = out[key]
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      existing &&
      typeof existing === "object" &&
      !Array.isArray(existing)
    ) {
      out[key] = merge(existing as Record<string, unknown>, value as Record<string, unknown>)
    } else {
      out[key] = value
    }
  }
  return out
}

function stripSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSecrets)
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (key === "apiKey") continue
      out[key] = stripSecrets(item)
    }
    return out
  }
  return value
}

const PROJECT_CONFIG_KEYS = new Set(["$schema", "version", "defaultModel", "theme", "maxSteps"])

function sanitizeProjectConfig(value: unknown): Record<string, unknown> {
  const stripped = stripSecrets(value)
  if (!stripped || typeof stripped !== "object" || Array.isArray(stripped)) return {}
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(stripped)) {
    if (PROJECT_CONFIG_KEYS.has(key)) out[key] = item
  }
  return out
}

async function quarantineConfig(path: string, reason: string): Promise<void> {
  const backup = `${path}.corrupt-${Date.now()}`
  try {
    await rename(path, backup)
    console.warn(`lavocode: ignored invalid config at ${path} (${reason}); moved it to ${backup}`)
  } catch (error) {
    console.warn(
      `lavocode: ignored invalid config at ${path} (${reason}); could not move it: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }
}

async function readJson(path: string): Promise<Record<string, unknown> | undefined> {
  const file = Bun.file(path)
  if (!(await file.exists())) return undefined
  try {
    const value: unknown = await file.json()
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("config must contain a JSON object")
    }
    return value as Record<string, unknown>
  } catch (error) {
    await quarantineConfig(path, error instanceof Error ? error.message : String(error))
    return undefined
  }
}

const FALLBACK_DEFAULT_MODEL = "free:vireonix-auto"

function resolveEnvString(value: unknown): string {
  if (typeof value !== "string") return ""
  return value.replace(/\$\{env:([A-Z0-9_]+)\}/g, (_, name: string) => process.env[name] ?? "")
}

function apiKeyConfigured(raw: Record<string, unknown>, provider: string): boolean {
  if (resolveEnvString(process.env[`${provider.toUpperCase()}_API_KEY`]).trim()) return true
  const providers = raw.providers
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) return false
  const providerConfig = (providers as Record<string, unknown>)[provider]
  if (!providerConfig || typeof providerConfig !== "object" || Array.isArray(providerConfig)) return false
  return Boolean(resolveEnvString((providerConfig as Record<string, unknown>).apiKey).trim())
}

function normalizeLegacyConfig(raw: Record<string, unknown>): Record<string, unknown> {
  const out = { ...raw }
  if (typeof out.defaultModel === "string" && out.defaultModel.startsWith("opencode:")) {
    out.defaultModel = FALLBACK_DEFAULT_MODEL
  }
  // A saved OpenRouter default is only usable with a key. When no key is
  // configured (in the config file or the environment) fall back to the
  // built-in keyless model so a fresh install works immediately.
  if (
    typeof out.defaultModel === "string" &&
    out.defaultModel.startsWith("openrouter:") &&
    !apiKeyConfigured(raw, "openrouter")
  ) {
    out.defaultModel = FALLBACK_DEFAULT_MODEL
  }
  const providers = out.providers
  if (providers && typeof providers === "object" && !Array.isArray(providers)) {
    const next = { ...(providers as Record<string, unknown>) }
    delete (next as Record<string, unknown>).opencode
    out.providers = next
  }
  return out
}

function parseWithDefaults(raw: Record<string, unknown>): ConfigType {
  return Config.parse(
    interpolate(merge(defaultConfig() as unknown as Record<string, unknown>, normalizeLegacyConfig(raw))),
  )
}

export async function loadConfig(projectRoot?: string): Promise<ConfigType> {
  await Bun.$`mkdir -p ${paths.home} ${paths.logs} ${paths.checkpoints}`.quiet()
  let raw: Record<string, unknown> = {}
  const user = await readJson(paths.config)
  if (user) {
    try {
      // Validate the user file in isolation so a bad value cannot discard a
      // valid project config or prevent the service from starting.
      parseWithDefaults(user)
      raw = merge(raw, user)
    } catch (error) {
      await quarantineConfig(paths.config, error instanceof Error ? error.message : String(error))
    }
  }
  if (projectRoot) {
    const projectConfig = paths.projectConfig(projectRoot)
    const project = await readJson(projectConfig)
    if (project) {
      const sanitized = sanitizeProjectConfig(project)
      try {
        parseWithDefaults(merge(raw, sanitized))
        raw = merge(raw, sanitized)
      } catch (error) {
        await quarantineConfig(projectConfig, error instanceof Error ? error.message : String(error))
      }
    }
  }
  const config = parseWithDefaults(raw)
  if (!config.installId) {
    config.installId = crypto.randomUUID()
    await saveConfig(config)
  }
  return config
}

export async function saveConfig(config: ConfigType): Promise<void> {
  await Bun.$`mkdir -p ${paths.home}`.quiet()
  const parsed = Config.parse(config)
  await Bun.write(paths.config, `${JSON.stringify(parsed, null, 2)}\n`, { mode: 0o600 })
  await Bun.$`chmod 600 ${paths.config}`.quiet()
}

export async function setProviderKey(provider: string, apiKey: string): Promise<ConfigType> {
  const config = await loadConfig()
  const providers = config.providers as Record<string, Record<string, unknown>>
  providers[provider] = { ...providers[provider], apiKey }
  config.providers = providers as ConfigType["providers"]
  await saveConfig(config)
  return config
}
