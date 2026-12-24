// A tile's thumbnail (MGGL-C-003, MGGL-C-004.4, MGGL-C-050.2/.5): read from the thumbnail route only while the tile is
// in the prefetch window, as a blob URL since an image element cannot send the auth header, and let go when it leaves.
// While a forwarding device cannot reach its media host nothing is read; once it can again, the thumbnail is read anew.
// An address once let go is dropped with it, so a tile coming back never renders it (SB-2).
import { useEffect, useState } from 'react'
import { GalleryRefusal, readThumbnail } from '../../lib/mggl-api'

export type ThumbnailState = { kind: 'none' } | { kind: 'shown'; url: string } | { kind: 'unavailable' } | { kind: 'unreachable' }

type Loaded = { mediaId: string } & ThumbnailState

const NONE: ThumbnailState = { kind: 'none' }

export function useThumbnail(mediaId: string, inWindow: boolean, hostUnreachable: boolean): ThumbnailState {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const wanted = inWindow && !hostUnreachable
  useEffect(() => {
    if (!wanted) return
    const reading = new AbortController()
    let url: string | null = null
    readThumbnail(mediaId, reading.signal)
      .then((blob) => {
        url = URL.createObjectURL(blob)
        setLoaded({ mediaId, kind: 'shown', url })
      })
      .catch((error: unknown) => {
        if (reading.signal.aborted) return
        const unreachable = error instanceof GalleryRefusal && error.category === 'host_unreachable'
        if (!unreachable && !(error instanceof GalleryRefusal)) console.warn(`[mggl] the thumbnail of ${mediaId} could not be read`, error)
        setLoaded({ mediaId, kind: unreachable ? 'unreachable' : 'unavailable' })
      })
    return () => {
      reading.abort()
      if (url === null) return
      const revoked = url
      URL.revokeObjectURL(revoked)
      // A revoked address is never rendered again (SB-2): the tile shows nothing until it is read anew.
      setLoaded((current) => (current?.kind === 'shown' && current.url === revoked ? null : current))
    }
  }, [mediaId, wanted])
  if (hostUnreachable) return { kind: 'unreachable' }
  if (!loaded || loaded.mediaId !== mediaId) return NONE
  if (loaded.kind === 'shown' && !inWindow) return NONE
  return loaded
}
