// The item's chat (MGGL-C-006.4, MGGL-C-007, MGGL-C-101): the chat of its origin message while that message exists,
// else the referencing chat updated last; an item with no chat (API-made, or forwarded as the media host sees it)
// carries its origin label instead.
import { originLabel, type OriginLabelValue } from './origin-label'

export interface ChatReference {
  chat: string
  title: string
  /** ISO 8601. */
  updated: string
  message: string
  branch: unknown
}

export interface ItemChatInput {
  origin: string
  device: string | null
  origin_message: { chat: string; title: string; message: string; branch: unknown } | null
  referencing: ChatReference[]
}

export interface ItemChatAnswer {
  label: { chat_title: string } | OriginLabelValue | null
  open_in_chat: { chat: string; message: string; branch: unknown } | null
}

export function itemChat(input: ItemChatInput): ItemChatAnswer {
  const chosen = input.origin_message ?? latestUpdated(input.referencing)
  if (chosen) {
    return { label: { chat_title: chosen.title }, open_in_chat: { chat: chosen.chat, message: chosen.message, branch: chosen.branch } }
  }
  return { label: originLabel(input.origin, input.device), open_in_chat: null }
}

function latestUpdated(references: readonly ChatReference[]): ChatReference | null {
  let latest: ChatReference | null = null
  for (const reference of references) {
    if (!latest || Date.parse(reference.updated) > Date.parse(latest.updated)) latest = reference
  }
  return latest
}
