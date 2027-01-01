// The harness's chat fixture (checks.md, Harness) through the test-only reference hook of MGEN-C-115
// (`call: test_reference`). The hook is the implementer's module `turbollm/src/media/test-reference-hook.ts`: nothing
// the release build bundles imports it (MGEN-C-053.11). It adds a message to a chat, or a copy of a given message,
// referencing media item IDs and job IDs through the same chat write that feeds the reference index (MGEN-C-108),
// never by a direct store call. Forks, edits, branch switches and deletes go through the daemon's real chat routes.
import type { Deps } from '../../../deps'
import { loadSeam } from './seam'

export const REFERENCE_HOOK = 'media/test-reference-hook.ts'

export interface ReferenceHook {
  /** Adds an assistant message to `conversationId` that references `mediaIds` (and unfinished `jobIds`). */
  addReferencingMessage(deps: Deps, opts: { conversationId: string; mediaIds?: string[]; jobIds?: string[] }): { messageId: string }
  /** Adds to `conversationId` a copy of message `messageId` with its references (an edit-style copy). */
  copyReferencingMessage(deps: Deps, opts: { conversationId: string; messageId: string }): { messageId: string }
}

/** The hook, or a test failure naming the criterion when it does not exist yet. */
export function referenceHook(criterion: string): Promise<ReferenceHook> {
  return loadSeam<ReferenceHook>(REFERENCE_HOOK, criterion)
}

/** A chat with one user message to use as a job's origin (`origin: {kind: chat, conversation, message}`). */
export function chatOrigin(deps: Deps, title = 'media chat'): { conversation: string; message: string } {
  const conversation = deps.db.createConversation({ title })
  const message = deps.db.addMessage(conversation.id, 'user', 'make a picture')
  return { conversation: conversation.id, message: message.id }
}
