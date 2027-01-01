// One result's media item (MGCH-C-037): its record through the parent's media read (deleted or not) and its bytes as
// a blob URL, read with the auth header an element's own request cannot send and let go when the result goes.
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { readMedia, readMediaFile } from '../../lib/mgch-api'
import { mgchKeys } from '../../lib/mgch-stream'
import type { MediaRecord } from './generation-types'

export function useMediaRecord(mediaId: string): MediaRecord | undefined {
  return useQuery({ queryKey: mgchKeys.media(mediaId), queryFn: ({ signal }) => readMedia(mediaId, signal), retry: false }).data
}

/** The item's file as an object URL once read; null until then or when it cannot be read. */
export function useMediaFileUrl(mediaId: string, wanted: boolean): string | null {
  const [loaded, setLoaded] = useState<{ mediaId: string; url: string } | null>(null)
  useEffect(() => {
    if (!wanted) return
    const reading = new AbortController()
    let url: string | null = null
    readMediaFile(mediaId, reading.signal)
      .then((blob) => {
        url = URL.createObjectURL(blob)
        setLoaded({ mediaId, url })
      })
      .catch((error: unknown) => {
        if (!reading.signal.aborted) console.warn(`[mgch] media item ${mediaId} could not be read`, error)
      })
    return () => {
      reading.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [mediaId, wanted])
  return loaded?.mediaId === mediaId ? loaded.url : null
}
