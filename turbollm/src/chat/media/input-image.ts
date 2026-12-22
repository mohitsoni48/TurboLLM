// The bytes of a generation's input image (MGCH-C-006, MGCH-C-010.2): an image the send carries (a data URL, or a stored
// `attachment:<id>`), an image attached earlier in this chat, or an image item this chat generated or a fork copied into
// it (`media:<id>`). Anything else is no input: the caller refuses it `invalid_input` on `input_image`.
import { readFile } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { attachmentRefId, isImageAttachmentRef } from '../attachments'
import type { ConversationStore } from '../db'
import type { ChatMediaPort } from './chat-media-port'
import { resolveInputReference } from './domain/input-reference'

const DATA_URL = /^data:[^;,]+;base64,(.*)$/s
const MEDIA_PREFIX = 'media:'

/** The bytes of an image a send carries, or null when it names none that can be read. */
export async function sentImageBytes(db: ConversationStore, image: string): Promise<Uint8Array | null> {
  const inline = DATA_URL.exec(image)
  if (inline) return Buffer.from(inline[1], 'base64')
  return attachmentBytes(db, image)
}

/** The bytes `reference` names for a generate call of chat `convId`, or null when the chat may not use it. */
export async function referenceBytes(db: ConversationStore, port: ChatMediaPort, convId: string, reference: string): Promise<Uint8Array | null> {
  if (reference.startsWith(MEDIA_PREFIX)) return mediaBytes(port, convId, reference.slice(MEDIA_PREFIX.length))
  if (!isImageAttachmentRef(reference)) return null
  const attached = db.getMessages(convId).some((m) => m.role === 'user' && m.attachments.includes(reference))
  return attached ? attachmentBytes(db, reference) : null
}

async function mediaBytes(port: ChatMediaPort, convId: string, mediaId: string): Promise<Uint8Array | null> {
  const item = port.mediaItem(mediaId)
  const file = item ? port.liveMediaFile(mediaId) : null
  const verdict = resolveInputReference(convId, item && {
    source: 'generated',
    chat: port.chatReferencesMedia(convId, mediaId) ? convId : '',
    mediaType: item.mediaType.startsWith('video/') ? 'video' : 'image',
    deleted: file === null,
  })
  if (!verdict.accepted || !file) {
    file?.destroy()
    return null
  }
  return readAll(file)
}

async function attachmentBytes(db: ConversationStore, reference: string): Promise<Uint8Array | null> {
  const id = attachmentRefId(reference)
  const file = id ? db.attachments.file(id) : null
  if (!file) return null
  try {
    return await readFile(file.path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function readAll(stream: Readable): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array))
  return Buffer.concat(chunks)
}
