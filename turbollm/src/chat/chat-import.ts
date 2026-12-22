// Chat import (F-024, F-036; R1 of the media-generation/gallery seam plan): reading an import file into the chat it
// describes, and writing that chat in one transaction (SB-14), so a failure partway leaves no chat. Three shapes are
// read: a TurboLLM export or debug snapshot (`.turbollm-chat.json`, its messages' generated-media descriptions
// included, MGGL-C-033), an OpenAI bare array, and an OpenAI object with `messages`. An entry that is not an object is
// skipped rather than failing the import.
import { randomUUID } from 'node:crypto'
import { withoutFileRefs } from './chat-export'
import type { ConversationStore, ToolCallRecord } from './db'
import type { GenerationPart } from './media/domain/generation-part'

/** A generated item as an export describes it (contract/media-gallery.ts ExportedMediaDescription), unchecked. */
export interface ImportedDescription {
  type: 'image' | 'video'
  mode: string | null
  prompt: string | null
  created: string | null
  deleted: boolean
  entry: string | null
  bytes: number | null
  sha256: string | null
}

export interface ImportedMessage {
  /** Assigned before writing, so an archive's media can name their message while the chat is not written yet. */
  id: string
  role: 'user' | 'assistant'
  content: string
  toolCalls?: ToolCallRecord[]
  transcript?: string
  media: ImportedDescription[]
}

export interface ImportedChat {
  /** Assigned before writing, as the messages' IDs are. */
  id: string
  title: string
  modelKey: string
  toolPolicy?: string
  /** Whether it came from a TurboLLM export (only that shape can carry media). */
  turbollm: boolean
  messages: ImportedMessage[]
}

export type ImportReading = { ok: true; chat: ImportedChat } | { ok: false; message: string }

/** The chat an import file describes, or why it is not one. */
export function readImportFile(raw: unknown): ImportReading {
  if (Array.isArray(raw)) return openAiChat(raw, undefined, undefined)
  if (typeof raw !== 'object' || raw === null) return refused('Body must be a JSON array or object.')
  const payload = raw as Record<string, unknown>
  if (payload.format === 'debug' || payload.format === 'export') return turbollmChat(payload)
  if (Array.isArray(payload.messages)) {
    const title = typeof payload.title === 'string' ? payload.title : undefined
    const model = typeof payload.model === 'string' ? payload.model : undefined
    return openAiChat(payload.messages, title, model)
  }
  return refused('Unrecognised format. Expected a .turbollm-chat.json file or an OpenAI-format JSON (array or object with "messages" array).')
}

function turbollmChat(payload: Record<string, unknown>): ImportReading {
  if (!Array.isArray(payload.messages)) return refused('Missing "messages" array.')
  if (typeof payload.chat_id !== 'string') return refused('Missing "chat_id" field.')
  if (typeof payload.title !== 'string') return refused('Missing "title" field.')
  const persona = typeof payload.persona === 'string' ? payload.persona : 'default'
  const messages = objects(payload.messages).flatMap(turbollmMessage)
  const chat: ImportedChat = { id: randomUUID(), title: payload.title || 'Imported chat', modelKey: typeof payload.model === 'string' ? payload.model : '', turbollm: true, messages }
  if (persona === 'research') chat.toolPolicy = 'force_web_search'
  return { ok: true, chat }
}

function turbollmMessage(m: Record<string, unknown>): ImportedMessage[] {
  if (m.role !== 'user' && m.role !== 'assistant') return []
  const content = typeof m.content === 'string' ? m.content : ''
  // Without their file references (chat-export.ts withoutFileRefs): the file brings no files, and a reference in it
  // could name another chat's.
  const toolCalls = Array.isArray(m.tool_calls) ? withoutFileRefs(objects(m.tool_calls) as unknown as ToolCallRecord[]) : []
  // A user's voice message brings its words but not its clip: with no typed text, the words become its text.
  const transcript = m.role === 'user' && typeof m.transcript === 'string' ? m.transcript : undefined
  const message: ImportedMessage = { id: randomUUID(), role: m.role, content: content || (transcript ?? ''), media: descriptions(m.media) }
  if (toolCalls.length > 0) message.toolCalls = toolCalls
  if (transcript !== undefined) message.transcript = transcript
  return [message]
}

function openAiChat(raw: unknown[], titleField: string | undefined, modelField: string | undefined): ImportReading {
  const usable = objects(raw).filter((m) => m.role === 'user' || m.role === 'assistant')
  if (usable.length === 0) return refused('No usable messages found (must have at least one user or assistant message).')
  const messages = usable.map((m): ImportedMessage => ({ id: randomUUID(), role: m.role as 'user' | 'assistant', content: coerceContent(m.content), media: [] }))
  return { ok: true, chat: { id: randomUUID(), title: deriveTitle(titleField, usable), modelKey: modelField ?? '', turbollm: false, messages } }
}

/** OpenAI vision content (`[{ type: 'text', text }, { type: 'image_url', ... }]`) as plain text. */
function coerceContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return objects(content)
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n')
  }
  return String(content ?? '')
}

function deriveTitle(titleField: string | undefined, messages: Record<string, unknown>[]): string {
  if (titleField?.trim()) return titleField.trim().slice(0, 60)
  for (const m of messages) {
    const text = coerceContent(m.content).trim()
    if (text) return text.replace(/\s+/g, ' ').slice(0, 60)
  }
  return 'Imported chat'
}

function descriptions(raw: unknown): ImportedDescription[] {
  if (!Array.isArray(raw)) return []
  return objects(raw).map((d) => ({
    type: d.type === 'video' ? 'video' : 'image',
    mode: typeof d.mode === 'string' ? d.mode : null,
    prompt: typeof d.prompt === 'string' ? d.prompt : null,
    created: typeof d.created === 'string' ? d.created : null,
    deleted: d.deleted === true,
    entry: typeof d.entry === 'string' ? d.entry : null,
    bytes: typeof d.bytes === 'number' ? d.bytes : null,
    sha256: typeof d.sha256 === 'string' ? d.sha256.toLowerCase() : null,
  }))
}

function objects(list: unknown[]): Record<string, unknown>[] {
  return list.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null && !Array.isArray(entry))
}

function refused(message: string): ImportReading {
  return { ok: false, message }
}

/** A not-included placeholder for a description the import did not bring (SF-8, `string:mggl.import.not_included`). */
export function notIncludedPart(description: ImportedDescription): GenerationPart {
  return {
    partId: randomUUID(),
    origin: 'imported',
    kind: 'owning',
    jobId: null,
    lastState: 'done',
    requested: { mode: description.mode, prompt: description.prompt },
    mediaItems: [],
    notIncluded: { type: description.type, mode: description.mode, prompt: description.prompt, createdAt: description.created },
  }
}

/** Writes the chat in one transaction; `extra` runs inside it (an archive import's media references). Each message
 *  gets `partsOf(message)` as its generation parts: by default one not-included placeholder per description. */
export function writeImportedChat(db: ConversationStore, chat: ImportedChat, options: { partsOf?: (message: ImportedMessage) => GenerationPart[]; extra?: () => void } = {}): string {
  const partsOf = options.partsOf ?? ((message: ImportedMessage) => message.media.map(notIncludedPart))
  return db.transaction(() => {
    const conversation = db.createConversation({ id: chat.id, title: chat.title, modelKey: chat.modelKey, toolPolicy: chat.toolPolicy })
    for (const message of chat.messages) {
      db.addMessage(conversation.id, message.role, message.content, { id: message.id, toolCalls: message.toolCalls })
      if (message.transcript !== undefined) db.setMessageTranscript(message.id, message.transcript)
      const parts = partsOf(message)
      if (parts.length > 0) db.updateMessage(message.id, { generationParts: parts })
    }
    options.extra?.()
    return conversation.id
  })
}
