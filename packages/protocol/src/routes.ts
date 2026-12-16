import { z } from "zod"
import {
  Config,
  Event,
  Mode,
  ModelInfo,
  PermissionAnswer,
  ProviderId,
  PromptInput,
  Session,
  ToolCall,
  Message,
  Part,
} from "@lavocode/schema"

const CreateSessionInputSchema = z.object({
  projectPath: z.string(),
  modelId: z.string().optional(),
  mode: Mode.optional(),
  prompt: PromptInput.omit({ sessionId: true }).partial({ projectPath: true }).optional(),
})
export const CreateSessionInput = CreateSessionInputSchema
export const ModeInput = z.object({ mode: Mode })
export const AnswerInput = PermissionAnswer.omit({ id: true })
export const ConnectInput = z.object({
  provider: ProviderId,
  apiKey: z.string().optional(),
  baseURL: z.string().optional(),
})
export const SessionDetail = z.object({
  session: Session,
  messages: z.array(Message),
  parts: z.array(Part),
  toolCalls: z.array(ToolCall),
})
export const ModelInput = z.object({ modelId: z.string() })
export const ContextInput = z.object({ path: z.string() })
export const FileSearchInput = z.object({ path: z.string(), query: z.string().optional() })
export const SessionExport = z.object({ markdown: z.string() })
export const SessionCompactResult = z.object({
  ok: z.boolean(),
  before: z.number(),
  after: z.number(),
  summary: z.string(),
  reason: z.string().optional(),
})
export const SessionListInput = z.object({
  projectPath: z.string().optional(),
  all: z.union([z.boolean(), z.stringbool()]).optional().default(false),
})
export const RenameInput = z.object({ title: z.string().min(1).max(200) })
export const ShellInput = z.object({
  path: z.string(),
  command: z.string().min(1),
  sessionId: z.string().optional(),
})
export const AgentInfo = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  mode: z.enum(["primary", "subagent"]),
})
export const PermissionInput = z.object({ sessionId: z.string().optional() })
export const PermissionsSummary = z.object({ text: z.string() })

export type RouteDefinition = {
  method: "GET" | "POST" | "PUT" | "DELETE"
  path: string
  summary: string
  body?: z.ZodType
  query?: z.ZodType
  response: z.ZodType
  stream?: boolean
}

export const routes = {
  health: {
    method: "GET",
    path: "/health",
    summary: "Service health",
    response: z.object({ ok: z.boolean(), version: z.string() }),
  },
  configGet: {
    method: "GET",
    path: "/config",
    summary: "Read configuration",
    response: Config,
  },
  configPut: {
    method: "PUT",
    path: "/config",
    summary: "Update configuration",
    body: Config,
    response: Config,
  },
  sessionCreate: {
    method: "POST",
    path: "/session",
    summary: "Create a session",
    body: CreateSessionInput,
    response: Session,
  },
  sessionList: {
    method: "GET",
    path: "/session",
    summary: "List sessions",
    query: SessionListInput,
    response: z.array(Session),
  },
  sessionGet: {
    method: "GET",
    path: "/session/:id",
    summary: "Read a session",
    response: SessionDetail,
  },
  sessionPrompt: {
    method: "POST",
    path: "/session/:id/prompt",
    summary: "Send a prompt",
    body: PromptInput.omit({ sessionId: true, projectPath: true }),
    response: Session,
  },
  sessionRename: {
    method: "POST",
    path: "/session/:id/rename",
    summary: "Rename a session",
    body: RenameInput,
    response: Session,
  },
  sessionDelete: {
    method: "POST",
    path: "/session/:id/delete",
    summary: "Delete a session",
    response: z.object({ ok: z.boolean() }),
  },
  sessionMode: {
    method: "POST",
    path: "/session/:id/mode",
    summary: "Switch agent mode",
    body: ModeInput,
    response: Session,
  },
  sessionModel: {
    method: "POST",
    path: "/session/:id/model",
    summary: "Switch session model",
    body: ModelInput,
    response: Session,
  },
  sessionClear: {
    method: "POST",
    path: "/session/:id/clear",
    summary: "Clear a conversation",
    response: z.object({ ok: z.boolean() }),
  },
  sessionCompact: {
    method: "POST",
    path: "/session/:id/compact",
    summary: "Compact a session conversation history",
    response: SessionCompactResult,
  },
  sessionExport: {
    method: "GET",
    path: "/session/:id/export",
    summary: "Export a session as Markdown",
    response: SessionExport,
  },
  sessionInterrupt: {
    method: "POST",
    path: "/session/:id/interrupt",
    summary: "Interrupt a session",
    response: z.object({ ok: z.boolean() }),
  },
  permissionAnswer: {
    method: "POST",
    path: "/permission/:id/answer",
    summary: "Answer a permission prompt",
    body: AnswerInput,
    response: z.object({ ok: z.boolean() }),
  },
  modelsList: {
    method: "GET",
    path: "/models",
    summary: "List models",
    response: z.array(ModelInfo),
  },
  agents: {
    method: "GET",
    path: "/agents",
    summary: "List built-in agents",
    response: z.array(AgentInfo),
  },
  shell: {
    method: "POST",
    path: "/shell",
    summary: "Run a shell command in a project directory",
    body: ShellInput,
    response: z.object({ ok: z.boolean(), output: z.string() }),
  },
  connect: {
    method: "POST",
    path: "/connect",
    summary: "Connect a provider",
    body: ConnectInput,
    response: Config,
  },
  projectContext: {
    method: "GET",
    path: "/project/context",
    summary: "Read AGENTS.md context",
    query: ContextInput,
    response: z.object({ text: z.string() }),
  },
  fileSearch: {
    method: "GET",
    path: "/files",
    summary: "Search files for @mentions",
    query: FileSearchInput,
    response: z.array(z.string()),
  },
  permissionsGet: {
    method: "GET",
    path: "/permissions",
    summary: "Read permission rules and grants",
    query: PermissionInput,
    response: PermissionsSummary,
  },
  events: {
    method: "GET",
    path: "/events",
    summary: "Subscribe to events",
    response: Event,
    stream: true,
  },
} satisfies Record<string, RouteDefinition>

export type CreateSessionInput = z.infer<typeof CreateSessionInputSchema>
export type ModeInput = z.infer<typeof ModeInput>
export type AnswerInput = z.infer<typeof AnswerInput>
export type ConnectInput = z.infer<typeof ConnectInput>
export type SessionDetail = z.infer<typeof SessionDetail>
export type ModelInput = z.infer<typeof ModelInput>
export type ContextInput = z.infer<typeof ContextInput>
export type FileSearchInput = z.infer<typeof FileSearchInput>
export type SessionExport = z.infer<typeof SessionExport>
export type SessionCompactResult = z.infer<typeof SessionCompactResult>
export type SessionListInput = z.infer<typeof SessionListInput>
export type RenameInput = z.infer<typeof RenameInput>
export type ShellInput = z.infer<typeof ShellInput>
export type AgentInfo = z.infer<typeof AgentInfo>
export type PermissionInput = z.infer<typeof PermissionInput>
export type PermissionsSummary = z.infer<typeof PermissionsSummary>

export type RouteName = keyof typeof routes
export type Route = (typeof routes)[RouteName]
