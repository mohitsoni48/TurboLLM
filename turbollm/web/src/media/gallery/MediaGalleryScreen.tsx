// The Workspace's Media mode (MGGL-C-001 to MGGL-C-010, MGGL-W-001): the chat list beside a grid of every generated
// item, newest first, with filters, storage, selection and delete; `/workspace/media/<id>` opens the viewer over the
// grid, so the grid keeps its scroll and back returns to it.
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { GalleryItem, GalleryItemAnswer } from '@contract/media-gallery'
import { WorkspaceTwoColumnShell } from '../../components/WorkspaceTwoColumnShell'
import { markDeleted } from '../../lib/mggl-stream'
import { browserLocale, formatCount } from '../mgen-strings'
import { GalleryContent } from './GalleryContent'
import { GalleryDeleteDialog } from './GalleryDeleteDialog'
import { GalleryHeader } from './GalleryHeader'
import { GalleryViewer } from './GalleryViewer'
import { useMgglText } from './mggl-strings'
import { useOpenInChat } from './open-in-chat'
import { useViewerRoute } from './use-viewer-route'
import { useGalleryAnnouncer } from './use-gallery-announcer'
import { useGalleryItems } from './use-gallery-queries'
import { type GallerySelection, useGallerySelection } from './use-gallery-selection'
import { useMediaHost } from './use-media-host'
import type { GalleryFilters } from './filter-state'

const ALL: GalleryFilters = { type: 'all', chat: null }
const keyOf = (filters: GalleryFilters) => `${filters.type}/${filters.chat ?? ''}`

export default function MediaGalleryScreen() {
  const t = useMgglText()
  const [filters, setFilters] = useState<GalleryFilters>(ALL)
  const { query, items, count } = useGalleryItems(filters)
  const host = useMediaHost()
  const selection = useGallerySelection(items.map((item) => item.id))
  const viewer = useViewerRoute(items)
  const openInChat = useOpenInChat()
  const counted = query.isPending ? null : count
  const announcer = useGalleryAnnouncer(keyOf(filters), counted === null ? null : t('mggl.result_count', { count: formatCount(counted, browserLocale()) }))

  const changeFilters = (next: GalleryFilters) => {
    if (keyOf(next) === keyOf(filters)) return
    setFilters(next)
    announcer.filtersChanged(keyOf(next))
  }
  const deleting = useDeleting(items, selection, (ids) => {
    announcer.say(t('mggl.deleted_announce', { count: formatCount(ids.length, browserLocale()) }))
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
          {announcer.message}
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
