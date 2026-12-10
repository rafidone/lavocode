import { Database } from "bun:sqlite"
import { mkdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import {
  type Event,
  type Message,
  type Mode,
  type Part,
  type Session,
  type SessionStatus,
  type ToolCall,
  newId,
} from "@lavocode/schema"

type SessionRow = {
  id: string
  project_id: string
  title: string
  agent_id: string
  mode: string
  status: string
  model_id: string
  created_at: number
  updated_at: number
}

type MessageRow = {
  id: string
  session_id: string
  role: string
  parent_id: string | null
  created_at: number
}

type PartRow = {
  id: string
  message_id: string
  type: string
  text: string
  tool_call_id: string | null
  metadata: string
  created_at: number
}

type ToolCallRow = {
  id: string
  session_id: string
  message_id: string
  tool: string
  label: string
  args: string
  status: string
  created_at: number
  finished_at: number | null
}

export class SessionStore {
  readonly db: Database
  private closed = false

  constructor(
    path: string,
    private readonly emit: (event: Event) => void = () => {},
  ) {
    const directory = dirname(path)
    if (directory && directory !== ".") mkdirSync(directory, { recursive: true })
    this.db = new Database(path, { create: true })
    this.db.exec("PRAGMA journal_mode = WAL")
    this.db.exec("PRAGMA foreign_keys = ON")
    this.migrate()
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        root_path TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        title TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        model_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS inbox_items (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        delivered_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        session_id TEXT,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        parent_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS parts (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        type TEXT NOT NULL,
        text TEXT NOT NULL,
        tool_call_id TEXT,
        metadata TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tool_calls (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        tool TEXT NOT NULL,
        label TEXT NOT NULL,
        args TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        finished_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS permissions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        pattern TEXT NOT NULL,
        decision TEXT NOT NULL,
        scope TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS checkpoints (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        tree_hash TEXT NOT NULL,
        patch TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id, seq);
      CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_parts_message ON parts(message_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_inbox_session ON inbox_items(session_id, status);
    `)
  }

  private rowToSession(row: SessionRow): Session {
    const modelId = this.normalizeModelId(row.model_id)
    return {
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      agentId: row.agent_id,
      mode: row.mode as Mode,
      status: row.status as SessionStatus,
      modelId,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  ensureProject(rootPath: string): string {
    const existing = this.db.query("SELECT id FROM projects WHERE root_path = ?").get(rootPath) as
      | { id: string }
      | undefined
    if (existing) return existing.id
    const id = newId("prj")
    const now = Date.now()
    this.db
      .query("INSERT INTO projects (id, root_path, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run(id, rootPath, now, now)
    return id
  }

  private normalizeModelId(modelId: string | undefined): string {
    const fallback = "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free"
    if (!modelId || modelId.startsWith("opencode:")) return fallback
    return modelId
  }

  createSession(
    rootPath: string,
    options: { agentId?: string; mode?: Mode; modelId?: string; title?: string } = {},
  ): Session {
    const projectId = this.ensureProject(rootPath)
    const now = Date.now()
    const session: Session = {
      id: newId("ses"),
      projectId,
      title: options.title ?? "New session",
      agentId: options.agentId ?? "build",
      mode: options.mode ?? "build",
      status: "idle",
      modelId: this.normalizeModelId(options.modelId),
      createdAt: now,
      updatedAt: now,
    }
    this.db
      .query(
        `INSERT INTO sessions (id, project_id, title, agent_id, mode, status, model_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        session.projectId,
        session.title,
        session.agentId,
        session.mode,
        session.status,
        session.modelId,
        now,
        now,
      )
    this.record({ type: "session.created", session })
    return session
  }

  getSession(id: string): Session | undefined {
    const row = this.db.query("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined
    return row ? this.rowToSession(row) : undefined
  }

  projectRoot(sessionId: string): string | undefined {
    const row = this.db
      .query(
        "SELECT projects.root_path AS root_path FROM sessions JOIN projects ON projects.id = sessions.project_id WHERE sessions.id = ?",
      )
      .get(sessionId) as { root_path: string } | undefined
    return row?.root_path
  }

  listSessions(options: { projectPath?: string; all?: boolean } = {}): Session[] {
    const projectPath = options.projectPath ? resolve(options.projectPath) : undefined
    const rows = this.db
      .query(
        `SELECT sessions.*, projects.root_path FROM sessions
         JOIN projects ON projects.id = sessions.project_id
         WHERE (? IS NULL OR projects.root_path = ?)
         ORDER BY sessions.updated_at DESC`,
      )
      .all(projectPath ?? null, projectPath ?? null) as Array<SessionRow & { root_path: string }>
    return rows
      .filter((row) => options.all === true || !row.title.startsWith("Subagent:"))
      .map((row) => this.rowToSession(row))
  }

  renameSession(id: string, title: string): Session | undefined {
    const session = this.getSession(id)
    if (!session) return undefined
    const updated: Session = { ...session, title, updatedAt: Date.now() }
    this.db.query("UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?").run(title, updated.updatedAt, id)
    this.record({ type: "session.updated", session: updated })
    return updated
  }

  deleteSession(id: string): boolean {
    if (!this.getSession(id)) return false
    const remove = this.db.transaction(() => {
      this.db.query("DELETE FROM parts WHERE message_id IN (SELECT id FROM messages WHERE session_id = ?)").run(id)
      for (const table of ["tool_calls", "messages", "checkpoints", "inbox_items", "permissions", "events"]) {
        this.db.query(`DELETE FROM ${table} WHERE session_id = ?`).run(id)
      }
      this.db.query("DELETE FROM sessions WHERE id = ?").run(id)
    })
    remove()
    return true
  }

  updateSession(session: Session): void {
    this.db
      .query(
        `UPDATE sessions SET title = ?, agent_id = ?, mode = ?, status = ?, model_id = ?, updated_at = ? WHERE id = ?`,
      )
      .run(session.title, session.agentId, session.mode, session.status, session.modelId, Date.now(), session.id)
    this.record({ type: "session.updated", session })
  }

  setSessionModel(id: string, modelId: string): Session | undefined {
    const session = this.getSession(id)
    if (!session) return undefined
    const updated: Session = { ...session, modelId, updatedAt: Date.now() }
    this.db.query("UPDATE sessions SET model_id = ?, updated_at = ? WHERE id = ?").run(modelId, updated.updatedAt, id)
    this.record({ type: "model.changed", sessionId: id, modelId })
    this.record({ type: "session.updated", session: updated })
    return updated
  }

  clearSession(id: string): boolean {
    const session = this.getSession(id)
    if (!session) return false
    this.db.query("DELETE FROM parts WHERE message_id IN (SELECT id FROM messages WHERE session_id = ?)").run(id)
    this.db.query("DELETE FROM tool_calls WHERE session_id = ?").run(id)
    this.db.query("DELETE FROM messages WHERE session_id = ?").run(id)
    this.db.query("DELETE FROM checkpoints WHERE session_id = ?").run(id)
    this.db.query("DELETE FROM inbox_items WHERE session_id = ?").run(id)
    this.db.query("DELETE FROM events WHERE session_id = ?").run(id)
    const updated: Session = {
      ...session,
      title: "New session",
      status: "idle",
      updatedAt: Date.now(),
    }
    this.db
      .query("UPDATE sessions SET title = ?, status = ?, updated_at = ? WHERE id = ?")
      .run(updated.title, updated.status, updated.updatedAt, id)
    this.record({ type: "session.cleared", sessionId: id })
    this.record({ type: "session.updated", session: updated })
    return true
  }

  compactSession(
    id: string,
    options: { keepRecent?: number } = {},
  ): { ok: boolean; before: number; after: number; summary: string } {
    const session = this.getSession(id)
    if (!session) return { ok: false, before: 0, after: 0, summary: "Session not found" }
    const detail = this.detail(id)
    if (!detail) return { ok: false, before: 0, after: 0, summary: "Session not found" }
    const messages = detail.messages
    const before = messages.length
    if (before === 0) return { ok: false, before: 0, after: 0, summary: "Nothing to compact in an empty session" }

    const keepRecent = Math.max(2, options.keepRecent ?? 4)
    if (before <= keepRecent) {
      return { ok: false, before, after: before, summary: "Session is already compact" }
    }

    let cut = Math.max(0, before - keepRecent)
    // Avoid splitting assistant tool_call from following tool result messages.
    while (cut > 0 && cut < before && messages[cut]?.role === "tool") cut -= 1
    const oldMessages = messages.slice(0, cut)
    const keptMessages = messages.slice(cut)
    if (oldMessages.length === 0) {
      return { ok: false, before, after: before, summary: "Session is already compact" }
    }

    const oldIds = oldMessages.map((message) => message.id)
    const oldIdSet = new Set(oldIds)
    const partsByMessage = new Map<string, Part[]>()
    for (const part of detail.parts) {
      if (!oldIdSet.has(part.messageId)) continue
      const list = partsByMessage.get(part.messageId) ?? []
      list.push(part)
      partsByMessage.set(part.messageId, list)
    }

    const summaryLines = ["[Compacted session history]", `Compacted ${oldMessages.length} earlier messages.`]
    for (const message of oldMessages) {
      for (const part of partsByMessage.get(message.id) ?? []) {
        if (part.type === "text") {
          const line = part.text.replace(/\s+/g, " ").trim().slice(0, 160)
          if (line) summaryLines.push(`- ${message.role}: ${line}`)
        } else if (part.type === "tool_call") {
          summaryLines.push(`- assistant tool_call: ${String(part.metadata.name ?? "tool")}`)
        } else if (part.type === "tool_result") {
          const line = part.text.replace(/\s+/g, " ").trim().slice(0, 120)
          if (line) summaryLines.push(`- tool_result: ${line}`)
        }
      }
      if (summaryLines.length >= 48) break
    }
    const summary = summaryLines.slice(0, 48).join("\n")

    const now = Date.now()
    const summaryAt = Math.max(0, (keptMessages[0]?.createdAt ?? now) - 1)
    const summaryMessageId = newId("msg")
    const summaryPartId = newId("part")
    this.db.transaction(() => {
      for (const messageId of oldIds) {
        this.db.query("DELETE FROM parts WHERE message_id = ?").run(messageId)
        this.db.query("DELETE FROM tool_calls WHERE message_id = ?").run(messageId)
        this.db.query("DELETE FROM messages WHERE id = ?").run(messageId)
      }
      this.db
        .query("INSERT INTO messages (id, session_id, role, parent_id, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(summaryMessageId, id, "user", null, summaryAt)
      this.db
        .query(
          "INSERT INTO parts (id, message_id, type, text, tool_call_id, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          summaryPartId,
          summaryMessageId,
          "text",
          summary,
          null,
          JSON.stringify({ compacted: true, before, kept: keptMessages.length }),
          summaryAt,
        )
      this.db.query("UPDATE sessions SET updated_at = ? WHERE id = ?").run(now, id)
    })()

    const after = 1 + keptMessages.length
    this.record({ type: "message.updated", messageId: summaryMessageId, sessionId: id, role: "user" })
    this.record({
      type: "part.updated",
      part: {
        id: summaryPartId,
        messageId: summaryMessageId,
        type: "text",
        text: summary,
        toolCallId: null,
        metadata: { compacted: true, before, kept: keptMessages.length },
        createdAt: now,
      },
    })
    this.record({ type: "session.compacted", sessionId: id, before, after, summary })
    const updated = this.getSession(id)
    if (updated) this.record({ type: "session.updated", session: updated })
    return { ok: true, before, after, summary }
  }

  permissionGrants(sessionId?: string): string[] {
    const rows = (
      sessionId
        ? this.db.query("SELECT pattern FROM permissions WHERE session_id = ? ORDER BY pattern").all(sessionId)
        : this.db.query("SELECT pattern FROM permissions ORDER BY session_id, pattern").all()
    ) as { pattern: string }[]
    return rows.map((row) => row.pattern)
  }

  latestEventSeq(): number {
    const row = this.db.query("SELECT COALESCE(MAX(seq), 0) AS seq FROM events").get() as { seq: number }
    return row.seq
  }

  private record(event: Event): number {
    const id = newId("evt")
    const now = Date.now()
    const sessionId = "sessionId" in event ? event.sessionId : null
    this.db
      .query("INSERT INTO events (id, session_id, type, payload, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, sessionId ?? null, event.type, JSON.stringify(event), now)
    const row = this.db.query("SELECT seq FROM events WHERE id = ?").get(id) as { seq: number }
    this.emit(event)
    return row.seq
  }

  appendEvent(event: Event): number {
    return this.record(event)
  }

  events(sessionId?: string, afterSeq = 0): Event[] {
    const rows = (
      sessionId
        ? this.db
            .query("SELECT payload FROM events WHERE session_id = ? AND seq > ? ORDER BY seq")
            .all(sessionId, afterSeq)
        : this.db.query("SELECT payload FROM events WHERE seq > ? ORDER BY seq").all(afterSeq)
    ) as { payload: string }[]
    return rows.map((row) => JSON.parse(row.payload) as Event)
  }

  enqueue(id: string, sessionId: string, type: string, payload: unknown): boolean {
    const existing = this.db.query("SELECT id FROM inbox_items WHERE id = ?").get(id)
    if (existing) return false
    this.db
      .query(
        "INSERT INTO inbox_items (id, session_id, type, payload, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
      )
      .run(id, sessionId, type, JSON.stringify(payload), Date.now())
    return true
  }

  pending(sessionId: string): { id: string; type: string; payload: unknown }[] {
    const rows = this.db
      .query(
        "SELECT id, type, payload FROM inbox_items WHERE session_id = ? AND status = 'pending' ORDER BY created_at",
      )
      .all(sessionId) as { id: string; type: string; payload: string }[]
    return rows.map((row) => ({ id: row.id, type: row.type, payload: JSON.parse(row.payload) }))
  }

  deliver(id: string): void {
    this.db.query("UPDATE inbox_items SET status = 'delivered', delivered_at = ? WHERE id = ?").run(Date.now(), id)
  }

  cancelPending(sessionId: string): void {
    this.db
      .query("UPDATE inbox_items SET status = 'cancelled' WHERE session_id = ? AND status = 'pending'")
      .run(sessionId)
  }

  cancel(id: string): void {
    this.db.query("UPDATE inbox_items SET status = 'cancelled' WHERE id = ? AND status = 'pending'").run(id)
  }

  addMessage(message: Message): void {
    this.db
      .query("INSERT INTO messages (id, session_id, role, parent_id, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(message.id, message.sessionId, message.role, message.parentId, message.createdAt)
    this.record({ type: "message.updated", messageId: message.id, sessionId: message.sessionId, role: message.role })
  }

  addPart(part: Part): void {
    this.db
      .query(
        "INSERT INTO parts (id, message_id, type, text, tool_call_id, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        part.id,
        part.messageId,
        part.type,
        part.text,
        part.toolCallId,
        JSON.stringify(part.metadata),
        part.createdAt,
      )
    this.record({ type: "part.updated", part })
  }

  updatePart(id: string, text: string): Part | undefined {
    const row = this.db.query("SELECT * FROM parts WHERE id = ?").get(id) as PartRow | undefined
    if (!row) return undefined
    this.db.query("UPDATE parts SET text = ? WHERE id = ?").run(text, id)
    const part: Part = {
      id: row.id,
      messageId: row.message_id,
      type: row.type as Part["type"],
      text,
      toolCallId: row.tool_call_id,
      metadata: JSON.parse(row.metadata) as Record<string, unknown>,
      createdAt: row.created_at,
    }
    this.record({ type: "part.updated", part })
    return part
  }

  updatePartText(id: string, text: string): void {
    this.db.query("UPDATE parts SET text = ? WHERE id = ?").run(text, id)
  }

  updatePartMetadata(id: string, metadata: Record<string, unknown>): Part | undefined {
    const row = this.db.query("SELECT * FROM parts WHERE id = ?").get(id) as PartRow | undefined
    if (!row) return undefined
    this.db.query("UPDATE parts SET metadata = ? WHERE id = ?").run(JSON.stringify(metadata), id)
    const part: Part = {
      id: row.id,
      messageId: row.message_id,
      type: row.type as Part["type"],
      text: row.text,
      toolCallId: row.tool_call_id,
      metadata,
      createdAt: row.created_at,
    }
    this.record({ type: "part.updated", part })
    return part
  }

  addToolCall(call: ToolCall): void {
    this.db
      .query(
        `INSERT INTO tool_calls (id, session_id, message_id, tool, label, args, status, created_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        call.id,
        call.sessionId,
        call.messageId,
        call.tool,
        call.label,
        JSON.stringify(call.args),
        call.status,
        call.createdAt,
        call.finishedAt,
      )
    this.record({ type: "tool.call.started", sessionId: call.sessionId, call })
  }

  finishToolCall(id: string, status: ToolCall["status"], output: string): void {
    const row = this.db.query("SELECT session_id FROM tool_calls WHERE id = ?").get(id) as
      | { session_id: string }
      | undefined
    this.db.query("UPDATE tool_calls SET status = ?, finished_at = ? WHERE id = ?").run(status, Date.now(), id)
    if (row) {
      this.record({
        type: "tool.call.finished",
        sessionId: row.session_id,
        callId: id,
        ok: status === "completed",
        output,
      })
    }
  }

  grantPermission(sessionId: string, pattern: string): void {
    this.db
      .query(
        "INSERT OR REPLACE INTO permissions (id, session_id, pattern, decision, scope, created_at) VALUES (?, ?, ?, 'allow', 'session', ?)",
      )
      .run(`${sessionId}:${pattern}`, sessionId, pattern, Date.now())
  }

  hasGrant(sessionId: string, pattern: string): boolean {
    return Boolean(
      this.db.query("SELECT id FROM permissions WHERE session_id = ? AND pattern = ?").get(sessionId, pattern),
    )
  }

  detail(id: string): { session: Session; messages: Message[]; parts: Part[]; toolCalls: ToolCall[] } | undefined {
    const session = this.getSession(id)
    if (!session) return undefined
    const messages = (
      this.db.query("SELECT * FROM messages WHERE session_id = ? ORDER BY created_at").all(id) as MessageRow[]
    ).map(
      (row): Message => ({
        id: row.id,
        sessionId: row.session_id,
        role: row.role as Message["role"],
        parentId: row.parent_id,
        createdAt: row.created_at,
      }),
    )
    const parts = (
      this.db
        .query(
          `SELECT parts.* FROM parts
           JOIN messages ON messages.id = parts.message_id
           WHERE messages.session_id = ?
           ORDER BY parts.created_at`,
        )
        .all(id) as PartRow[]
    ).map(
      (row): Part => ({
        id: row.id,
        messageId: row.message_id,
        type: row.type as Part["type"],
        text: row.text,
        toolCallId: row.tool_call_id,
        metadata: JSON.parse(row.metadata) as Record<string, unknown>,
        createdAt: row.created_at,
      }),
    )
    const toolCalls = (
      this.db.query("SELECT * FROM tool_calls WHERE session_id = ? ORDER BY created_at").all(id) as ToolCallRow[]
    ).map(
      (row): ToolCall => ({
        id: row.id,
        sessionId: row.session_id,
        messageId: row.message_id,
        tool: row.tool as ToolCall["tool"],
        label: row.label as ToolCall["label"],
        args: JSON.parse(row.args) as Record<string, unknown>,
        status: row.status as ToolCall["status"],
        createdAt: row.created_at,
        finishedAt: row.finished_at,
      }),
    )
    return { session, messages, parts, toolCalls }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }
}
