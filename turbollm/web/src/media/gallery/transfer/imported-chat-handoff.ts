// What an import made outside the chat screen hands to the chat it opens (owner decision MGGL-R26-SF-1: Media's Import
// behaves as Chat's and opens the imported chat when done): the result line an import says (MGGL-C-042.5), and the
// model the file names that this machine lacks, so the opened chat shows them as Chat's own import does. Carried as
// the navigation's state. Pure.

export interface ImportedChatHandoff {
  /** The import's result line, or null when it has none. */
  notice: string | null
  /** The model the file names that this machine does not have, or null. */
  missingModel: string | null
}

export const NO_HANDOFF: ImportedChatHandoff = { notice: null, missingModel: null }

/** The handoff in a navigation's state, or none when the state holds none. */
export function importedChatHandoff(state: unknown): ImportedChatHandoff {
  if (typeof state !== 'object' || state === null || !('importedChat' in state)) return NO_HANDOFF
  const handoff = (state as { importedChat: unknown }).importedChat
  if (typeof handoff !== 'object' || handoff === null) return NO_HANDOFF
  const { notice, missingModel } = handoff as Record<string, unknown>
  return { notice: typeof notice === 'string' ? notice : null, missingModel: typeof missingModel === 'string' ? missingModel : null }
}

/** The navigation state that carries `handoff` to the opened chat. */
export function importedChatState(handoff: ImportedChatHandoff): { importedChat: ImportedChatHandoff } {
  return { importedChat: handoff }
}

export function hasHandoff(handoff: ImportedChatHandoff): boolean {
  return handoff.notice !== null || handoff.missingModel !== null
}
