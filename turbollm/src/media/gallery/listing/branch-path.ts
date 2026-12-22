// The activations that show a message on a branch not shown (MGGL-C-007.3): the message versions to switch to, in
// order, through the existing branch switch (chat-routes.ts activate). A version switch restores the tail frozen under
// the version switched to (db.ts freezeTail, restoreTail), so a message frozen in a tail is shown by first showing
// the version it was frozen under.
import type { Message } from '../../../chat/db'

/** The part of the chat store the path reads. */
export interface BranchSource {
  getMessage(id: string): Message | null
  getMessageVariants(variantGroup: string): Message[]
}

/** How deep a chain of nested branches is followed before giving up (a cycle would be a corrupt database). */
const MAX_DEPTH = 64

/** The messages to activate, in order, so `messageId` is shown; empty when it already is or cannot be reached. */
export function branchPath(source: BranchSource, messageId: string): string[] {
  return pathTo(source, messageId, 0) ?? []
}

function pathTo(source: BranchSource, messageId: string, depth: number): string[] | null {
  const message = source.getMessage(messageId)
  if (!message || depth > MAX_DEPTH) return null
  if (message.isActive) return []
  if (message.branchOf) return pathTo(source, message.branchOf, depth + 1)
  if (!message.variantGroup) return null
  const group = source.getMessageVariants(message.variantGroup)
  if (group.some((member) => member.isActive)) return [message.id]
  const frozen = group.find((member) => member.branchOf)
  if (!frozen?.branchOf) return null
  const before = pathTo(source, frozen.branchOf, depth + 1)
  return before ? [...before, message.id] : null
}
