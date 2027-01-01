// The Workspace's Media mode (MGGL-C-001 to MGGL-C-010, MGGL-W-001): the chat list beside a grid of every generated
// item, newest first, with filters, storage, selection and delete; `/workspace/media/<id>` opens the viewer over the
// grid, so the grid keeps its scroll and back returns to it.
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { GalleryItem, GalleryItemAnswer } from '@contract/media-gallery'
import { WorkspaceTwoColumnShell } from '../../components/WorkspaceTwoColumnShell'
import { markDeleted } from '../../lib/mggl-stream'
import { GalleryContent } from './GalleryContent'
import { GalleryDeleteDialog } from './GalleryDeleteDialog'
import { GalleryHeader } from './GalleryHeader'
import { GalleryViewer } from './GalleryViewer'
import { useMgglCountText } from './mggl-strings'
import { useOpenInChat } from './open-in-chat'
import { useViewerRoute } from './use-viewer-route'
import { useGalleryAnnouncer } from './use-gallery-announcer'
import { useChatOptions, useGalleryItems } from './use-gallery-queries'
import { type GallerySelection, useGallerySelection } from './use-gallery-selection'
import { useMediaHost } from './use-media-host'
import type { GalleryFilters } from './filter-state'

const ALL: GalleryFilters = { type: 'all', chat: null }
const keyOf = (filters: GalleryFilters) => `${filters.type}/${filters.chat ?? ''}`

export default function MediaGalleryScreen() {
  const countText = useMgglCountText()
  const [filters, setFilters] = useChosenChatKept(useState<GalleryFilters>(ALL))
  const { query, items, count } = useGalleryItems(filters)
  const host = useMediaHost()
  const selection = useGallerySelection(items.map((item) => item.id))
  const viewer = useViewerRoute(items)
  const openInChat = useOpenInChat()
  const counted = query.isPending ? null : count
  const announcer = useGalleryAnnouncer(keyOf(filters), counted === null ? null : countText('mggl.result_count', counted))

  const changeFilters = (next: GalleryFilters) => {
    if (keyOf(next) === keyOf(filters)) return
    setFilters(next)
    announcer.filtersChanged(keyOf(next))
  }
  const deleting = useDeleting(items, selection, (ids) => {
    announcer.say(countText('mggl.deleted_announce', ids.length))
    if (viewer.mediaId !== null && ids.includes(viewer.mediaId)) viewer.close()
  })
  const actions = { download: viewer.download, openInChat: (item: GalleryItem) => void openInChat(item), askDelete: deleting.ask }

  return (
    <WorkspaceTwoColumnShell>
      <div data-testid="mggl.screen" className="flex min-h-0 flex-1 flex-col">
        <GalleryHeader
          filters={filters}
          onFilters={changeFilters}
          count={counted}
          host={host}
          selecting={selection.selecting}
          selected={selection.ids.size}
          onSelect={selection.toggleSelecting}
          onDelete={deleting.askSelected}
        />
        <GalleryContent
          query={query}
          items={items}
          filtered={keyOf(filters) !== keyOf(ALL)}
          onClearFilters={() => changeFilters(ALL)}
          selection={selection}
          unreachableHost={host.unreachableHost}
          actions={actions}
          onOpen={viewer.open}
        />
        <div role="status" aria-live="polite" className="sr-only">
          <span key={announcer.announcement.sequence}>{announcer.announcement.text}</span>
        </div>
      </div>
      {viewer.mediaId !== null && (
        <GalleryViewer
          mediaId={viewer.mediaId}
          unreachableHost={host.unreachableHost}
          previous={viewer.previous}
          next={viewer.next}
          onClose={viewer.close}
          onOpenInChat={actions.openInChat}
          onAskDelete={deleting.ask}
        />
      )}
      {deleting.items.length > 0 && <GalleryDeleteDialog items={deleting.items} onClose={deleting.cancel} onDeleted={deleting.done} />}
    </WorkspaceTwoColumnShell>
  )
}

/** The filters, with a chosen chat that left the chat filter's options (it was deleted) reset to every chat (SB-3), so
 *  the filter never reads "All chats" while it still narrows the list to a chat that is gone. */
function useChosenChatKept([filters, setFilters]: [GalleryFilters, (filters: GalleryFilters) => void]): [GalleryFilters, (filters: GalleryFilters) => void] {
  const options = useChatOptions().data
  if (filters.chat !== null && options !== undefined && !options.some((option) => option.id === filters.chat)) {
    const reset = { ...filters, chat: null }
    setFilters(reset)
    return [reset, setFilters]
  }
  return [filters, setFilters]
}

/** The items a delete confirmation is open for: the selection when the item asked about is in it, else that item. */
function useDeleting(items: GalleryItem[], selection: GallerySelection, onDeleted: (ids: string[]) => void) {
  const qc = useQueryClient()
  const [asked, setAsked] = useState<GalleryItemAnswer[]>([])
  const selected = () => items.filter((listed) => selection.ids.has(listed.id))
  return {
    items: asked,
    ask: (item: GalleryItem) => setAsked(selection.ids.has(item.id) ? selected() : [item]),
    askSelected: () => setAsked(selected()),
    cancel: () => setAsked([]),
    done(ids: string[]) {
      for (const id of ids) markDeleted(qc, id)
      setAsked([])
      selection.clear()
      onDeleted(ids)
    },
  }
}
