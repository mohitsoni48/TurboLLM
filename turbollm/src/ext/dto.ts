// turbollm/src/ext/dto.ts
//
// Store types → public wire shapes (spec 27 §3.2). This boundary is the whole reason the
// public contract can stay stable while the internal row model keeps moving: nothing
// TurboLLM-internal has a path onto the wire unless it is named here.
import type { AttachmentStore } from '../chat/attachments.js'
import type { ToolCallRecord } from '../chat/db.js'
import { LOCAL_SCOPE } from '../chat/store/chat-store.js'
import type { Chat, ChatMessage } from '../chat/store/types.js'
import type { PublicRun } from './run-manager.js'

/** Every field of the stored tool call, public or not. A field added to ToolCallRecord does not compile until it is
 *  named here, so whether it goes on the wire is decided, never inherited: the record also carries run_python's
 *  stored-file references and Code's diffs, which are this install's own (GitHub #52). */
const TOOL_CALL_FIELDS = {
  id: 'public',
  name: 'public',
  args: 'public',
  result: 'public',
  error: 'public',
  files: 'internal',
  outputs: 'internal',
  notKept: 'internal',
  diff: 'internal',
  patch: 'internal',
  firstChangedLine: 'internal',
  subagent: 'internal',
  reverted: 'internal',
} as const satisfies Record<keyof ToolCallRecord, 'public' | 'internal'>

type ToolCallField = keyof typeof TOOL_CALL_FIELDS
export type PublicToolCallField = { [K in ToolCallField]: (typeof TOOL_CALL_FIELDS)[K] extends 'public' ? K : never }[ToolCallField]

/** The tool-call fields this API sends (openapi.ts documents each). */
export const PUBLIC_TOOL_CALL_FIELDS = (Object.keys(TOOL_CALL_FIELDS) as ToolCallField[])
  .filter((k): k is PublicToolCallField => TOOL_CALL_FIELDS[k] === 'public')

/** A stored tool call as this API sends it: its public fields and nothing else. The store keeps tool calls untyped
 *  (ChatMessage.toolCalls), so an entry that is not an object is left out rather than guessed at. */
export function toToolCallDTO(call: unknown): Record<string, unknown> | null {
  if (typeof call !== 'object' || call === null || Array.isArray(call)) return null
  const out: Record<string, unknown> = {}
  for (const k of PUBLIC_TOOL_CALL_FIELDS) if (Object.hasOwn(call, k)) out[k] = (call as Record<string, unknown>)[k]
  return out
}

/** A run's `tool_call` event as this API streams it: the call's public fields, and `status`, where it stands. The one
 *  other way a tool call leaves this API, so it goes through the same fields as a stored one. */
export function toToolCallEventDTO(data: unknown): Record<string, unknown> | null {
  const out = toToolCallDTO(data)
  if (out && Object.hasOwn(data as object, 'status')) out.status = (data as Record<string, unknown>).status
  return out
}

export const HEAVY_FIELDS = ['reasoning', 'attachments', 'tool_calls', 'usage', 'metadata'] as const
export type HeavyField = (typeof HEAVY_FIELDS)[number]

export function parseInclude(raw: string | undefined): Set<HeavyField> {
  if (!raw) return new Set()
  const wanted = raw.split(',').map((s) => s.trim())
  return new Set(HEAVY_FIELDS.filter((f) => wanted.includes(f)))
}

export function toChatDTO(c: Chat): Record<string, unknown> {
  // `tenant` is deliberately absent: a caller only ever sees its own tenant's data, so
  // echoing it is noise — and omitting it removes a class of cross-tenant leak.
  return {
    id: c.id, owner: c.owner, title: c.title, model: c.model,
    system_prompt: c.systemPrompt, sampling: c.sampling, metadata: c.metadata,
    message_count: c.messageCount, last_message_at: c.lastMessageAt, version: c.version,
    created_at: c.createdAt, updated_at: c.updatedAt,
  }
}

/** `attachments` reads back an image the chat store keeps as a file (chat/attachments.ts) to the data: URI this API
 *  documents, for `include=attachments` only: an API key cannot reach /api/v1/attachments. An image whose file is
 *  gone is left out, as it is from an engine prompt (AttachmentStore.resolveMedia). Only the in-app (local) scope's
 *  rows hold real references; another tenant's `attachment:` string is one it posted itself, so it goes back as
 *  stored and never reads a file, which would otherwise hand out a local image to anyone who knows its hash. */
export async function toMessageDTO(
  m: ChatMessage, include: Set<HeavyField>, attachments: Pick<AttachmentStore, 'inline'>,
  tenant: string = LOCAL_SCOPE.tenant,
): Promise<Record<string, unknown>> {
  const base: Record<string, unknown> = {
    id: m.id, chat_id: m.chatId, seq: m.seq, role: m.role, content: m.content,
    status: m.status, version: m.version, created_at: m.createdAt, edited: m.edited,
  }
  if (include.has('reasoning')) base.reasoning = m.reasoning
  if (include.has('attachments')) {
    base.attachments = tenant === LOCAL_SCOPE.tenant ? await inlineAll(m.attachments, attachments) : m.attachments
  }
  if (include.has('tool_calls')) base.tool_calls = m.toolCalls.map(toToolCallDTO).filter((c) => c !== null)
  if (include.has('usage')) base.usage = m.usage
  if (include.has('metadata')) base.metadata = m.metadata
  return base
}

async function inlineAll(refs: string[], attachments: Pick<AttachmentStore, 'inline'>): Promise<string[]> {
  const inlined = await Promise.all(refs.map((a) => attachments.inline(a)))
  return inlined.filter((a): a is string => a !== null)
}

export function toRunDTO(r: PublicRun): Record<string, unknown> {
  return {
    id: r.id, chat_id: r.chatId, message_id: r.messageId, status: r.status,
    event_seq: r.eventSeq, error: r.error, created_at: r.createdAt, ended_at: r.endedAt,
  }
}
