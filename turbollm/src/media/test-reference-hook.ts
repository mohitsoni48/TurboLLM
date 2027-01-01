// Test-only (MGEN-C-053.11, MGEN-C-115): stands in for media-generation/chat, which writes a message's media
// references when it lands. Not an entry of tsup.config.ts and imported by no daemon module, so a release build
// holds none of it; tests load it by path.
import type { Deps } from '../deps'

function references(deps: Deps) {
  const media = deps.media
  if (!media) throw new Error('media generation is not wired in this daemon')
  return media.module.store.repo
}

/** Adds an assistant message to `conversationId` that references `mediaIds` (and unfinished `jobIds`). */
export function addReferencingMessage(deps: Deps, opts: { conversationId: string; mediaIds?: string[]; jobIds?: string[] }): { messageId: string } {
  const repo = references(deps)
  const message = deps.db.addMessage(opts.conversationId, 'assistant', '')
  for (const id of opts.mediaIds ?? []) repo.addRef(message.id, 'media', id)
  for (const id of opts.jobIds ?? []) repo.addRef(message.id, 'job', id)
  return { messageId: message.id }
}

/** Adds to `conversationId` a copy of message `messageId` with its references (an edit-style copy). */
export function copyReferencingMessage(deps: Deps, opts: { conversationId: string; messageId: string }): { messageId: string } {
  const message = deps.db.addMessage(opts.conversationId, 'assistant', '')
  references(deps).copyRefs(opts.messageId, message.id)
  return { messageId: message.id }
}
