// The gallery's view of media items (MGGL-C-101, plan section 5): the parent's record with its hash, the item's chat
// (with the referencing message and the branch path that shows it), how many chats reference it, and the origin
// label of an item with no chat. Built from the reference index for a page of items at once.
import type { GalleryItem, ItemChat, OriginLabel, ReferencingChats } from '../../../contract/media-gallery'
import { mediaView } from '../../http/media-views'
import type { MediaItem } from '../../store/media-repository'
import { itemChat } from '../domain/item-chat'
import { type BranchSource, branchPath } from './branch-path'
import type { GalleryQueries, ItemReference } from './gallery-queries'

export interface ListingSources {
  queries: GalleryQueries
  branches: BranchSource
  /** The current name of the link token an item was forwarded through (SF-12), by its ID; null when it is gone. */
  linkName(linkId: string): string | null
}

export interface ItemChats {
  chat: ItemChat | null
  referencing_chats: ReferencingChats
}

export class GalleryListing {
  constructor(private readonly sources: ListingSources) {}

  /** The gallery view of each item, in the order given. */
  view(items: readonly MediaItem[]): GalleryItem[] {
    const chats = this.chatsOf(items)
    return items.map((item) => {
      const found = chats.get(item.id) ?? { chat: null, referencing_chats: { count: 0 } }
      return { ...(mediaView(item) as Omit<GalleryItem, 'sha256' | 'chat' | 'referencing_chats' | 'origin_label'>), sha256: item.sha256 ?? null, ...found, origin_label: found.chat ? null : this.originLabel(item) }
    })
  }

  /** Each item's chat and referencing chats, read again (the page's re-resolve after a chat changes). */
  chatsOf(items: readonly MediaItem[]): Map<string, ItemChats> {
    const references = this.sources.queries.referencesOf(items.map((item) => item.id))
    return new Map(items.map((item) => [item.id, this.chatOf(item, references.get(item.id) ?? [])]))
  }

  private chatOf(item: MediaItem, references: ItemReference[]): ItemChats {
    const chatIds = [...new Set(references.map((reference) => reference.conversationId))]
    const referencing: ReferencingChats = chatIds.length === 1 ? { count: 1, title: references[0].title } : { count: chatIds.length }
    const originMessage = item.origin.kind === 'chat' ? references.find((reference) => reference.messageId === item.origin.message) : undefined
    const shownFirst = [...references].sort((a, b) => Number(b.active) - Number(a.active))
    const answer = itemChat({
      origin: String(item.origin.kind),
      device: null,
      origin_message: originMessage ? asChoice(originMessage) : null,
      referencing: shownFirst.map((reference) => ({ ...asChoice(reference), updated: reference.updatedAt })),
    })
    const open = answer.open_in_chat
    if (!open) return { chat: null, referencing_chats: referencing }
    const chosen = references.find((reference) => reference.messageId === open.message) as ItemReference
    return { chat: { id: chosen.conversationId, title: chosen.title, message_id: chosen.messageId, branch_path: branchPath(this.sources.branches, chosen.messageId) }, referencing_chats: referencing }
  }

  private originLabel(item: MediaItem): OriginLabel | null {
    const linkId = typeof item.origin.link === 'string' ? item.origin.link : null
    const recorded = typeof item.origin.link_name === 'string' ? item.origin.link_name : null
    const device = (linkId ? this.sources.linkName(linkId) : null) ?? recorded
    const label = itemChat({ origin: String(item.origin.kind), device, origin_message: null, referencing: [] }).label
    return label && 'origin_key' in label ? label : null
  }
}

function asChoice(reference: ItemReference): { chat: string; title: string; message: string; branch: null } {
  return { chat: reference.conversationId, title: reference.title, message: reference.messageId, branch: null }
}
