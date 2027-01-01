// The viewer's address (MGGL-W-001.2/.3, MGGL-C-006.3): opening a tile pushes `/workspace/media/<id>` so back returns
// to the grid where it was; previous and next replace it, moving through the filtered list; closing goes back when the
// viewer was opened from the grid, else to the grid's address.
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import type { GalleryItem } from '@contract/media-gallery'
import { requestMediaAddress } from '../../lib/mggl-api'
import { useMgglText } from './mggl-strings'
import { saveFromAddress } from '../../lib/save-from-address'
import { addressRefusalText } from './transfer-address'
import { pageTimeZone } from './use-gallery-queries'

const GRID = '/workspace/media'

interface ViewerState {
  fromGrid?: boolean
}

export interface ViewerRoute {
  mediaId: string | null
  open(item: GalleryItem): void
  previous: (() => void) | null
  next: (() => void) | null
  close(): void
  /** Saves an item through a download address; a refusal is said in a toast. */
  download(item: GalleryItem): void
}

export function useViewerRoute(items: GalleryItem[]): ViewerRoute {
  const t = useMgglText()
  const navigate = useNavigate()
  const location = useLocation()
  const mediaId = useParams().mediaId ?? null
  const state = (location.state ?? {}) as ViewerState
  const at = mediaId === null ? -1 : items.findIndex((item) => item.id === mediaId)
  const moveTo = (item: GalleryItem | undefined) => (item && at >= 0 ? () => navigate(`${GRID}/${encodeURIComponent(item.id)}`, { replace: true, state }) : null)
  return {
    mediaId,
    open: (item) => navigate(`${GRID}/${encodeURIComponent(item.id)}`, { state: { fromGrid: true } satisfies ViewerState }),
    previous: moveTo(items[at - 1]),
    next: moveTo(items[at + 1]),
    close: () => (state.fromGrid ? navigate(-1) : navigate(GRID, { replace: true })),
    download(item) {
      requestMediaAddress(item.id, 'download', pageTimeZone())
        .then((address) => saveFromAddress(address.url))
        .catch((error: unknown) => toast.error(addressRefusalText(t, error)))
    },
  }
}
