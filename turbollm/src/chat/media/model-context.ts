// What a later turn's model reads of a reply's generations (MGCH-C-006.4): each item the reply made, named by its
// `media:<id>` reference with the job's mode and prompt, so the model can name it as a generate call's input. Never
// the item's bytes and never an image part.
import { isImageAttachmentRef } from '../attachments'
import type { Message } from '../db'

/** `text` with a line per generated item of `message` added; `text` itself when the message made none. */
export function withGenerationsNoted(message: Message, text: string): string {
  const lines: string[] = []
  for (const part of message.generationParts ?? []) {
    const prompt = typeof part.requested.prompt === 'string' ? part.requested.prompt : ''
    for (const item of part.mediaItems) lines.push(`[Generated media:${item.id} (${String(part.requested.mode)}) from the prompt ${JSON.stringify(prompt)}]`)
  }
  if (lines.length === 0) return text
  return text.trim() ? `${text}\n\n${lines.join('\n')}` : lines.join('\n')
}

/** `text` with a line naming each stored image of `attachments` by its reference, so a generate call can name it as its
 *  input; for a turn that offers the generate tools. */
export function withImagesNamed(attachments: readonly string[], text: string): string {
  const lines = attachments.filter(isImageAttachmentRef).map((reference) => `[Attached image: ${reference}]`)
  return [text.trim() ? text : '', ...lines].filter(Boolean).join('\n\n') || text
}
