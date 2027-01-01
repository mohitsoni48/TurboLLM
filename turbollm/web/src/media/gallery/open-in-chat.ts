// Open in chat (MGGL-C-007): the viewer switches the item's chat to the branch that shows its message, one activation
// per variant on the way (`branch_path`), then opens the chat at `?message=<id>&media=<id>`; the chat screen brings that
// message into view and marks the item (MarkedMediaContext). A refused switch (the chat is generating, SF-14) is said
// and the chat opens on the branch it shows.
import { useQueryClient } from '@tanstack/react-query'
import { createContext, type RefObject, useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import type { GalleryItem } from '@contract/media-gallery'
import { ApiError } from '../../lib/api'
import { activateVariant } from '../../lib/chat-api'

export interface MarkedMedia {
  messageId: string
  mediaId: string
}

export function useOpenInChat(): (item: GalleryItem) => Promise<void> {
  const navigate = useNavigate()
  const qc = useQueryClient()
  return useCallback(
    async (item: GalleryItem) => {
      const chat = item.chat
      if (!chat) return
      try {
        for (const messageId of chat.branch_path) await activateVariant(chat.id, messageId)
      } catch (error) {
        if (!(error instanceof ApiError)) throw error
        toast.error(error.message)
      }
      await qc.invalidateQueries({ queryKey: ['conversation', chat.id] })
      await qc.invalidateQueries({ queryKey: ['message-variants'] })
      const marked = new URLSearchParams({ message: chat.message_id, media: item.id })
      await navigate(`/workspace/chat/${encodeURIComponent(chat.id)}?${marked}`)
    },
    [navigate, qc],
  )
}

/** The item a chat was opened on from the gallery, read from its address. */
export function useMarkedFromAddress(search: URLSearchParams): MarkedMedia | null {
  const messageId = search.get('message')
  const mediaId = search.get('media')
  return useMemo(() => (messageId && mediaId ? { messageId, mediaId } : null), [messageId, mediaId])
}

export const MarkedMediaContext = createContext<MarkedMedia | null>(null)

/** Whether item `mediaId` of message `messageId` is the one the chat was opened on. */
export function useIsMarked(messageId: string, mediaId: string): boolean {
  const marked = useContext(MarkedMediaContext)
  return marked?.messageId === messageId && marked.mediaId === mediaId
}

/** Brings the marked message's row into view once it is rendered (`rendered`: the messages shown), once per item the
 *  chat is opened on. */
export function useRevealMarkedMessage(scroller: RefObject<HTMLElement | null>, marked: MarkedMedia | null, rendered: number): void {
  const revealed = useRef<string | null>(null)
  useEffect(() => {
    if (!marked || rendered === 0) return
    const key = `${marked.messageId}/${marked.mediaId}`
    if (revealed.current === key) return
    const rows = [...(scroller.current?.querySelectorAll<HTMLElement>('[data-testid="chat.message"]') ?? [])]
    const row = rows.find((element) => element.dataset.messageId === marked.messageId)
    if (!row) return
    revealed.current = key
    row.scrollIntoView({ block: 'center' })
  }, [scroller, marked, rendered])
}
