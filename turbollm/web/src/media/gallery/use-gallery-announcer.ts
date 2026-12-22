// The gallery's polite announcements (MGGL-C-060.4): the result count once per filter change, said when the changed
// filters' first page is read, and the number of items a delete removed. Nothing else is said, so a count that changes
// by paging or by a notice is shown but not announced.
import { useState } from 'react'

interface Pending {
  /** The filters whose count is to be said once read. */
  filtersKey: string
}

export interface GalleryAnnouncer {
  message: string
  /** The filters changed to `filtersKey`: their count is said once it is read. */
  filtersChanged(filtersKey: string): void
  say(message: string): void
}

/** `countText` is the result count of `filtersKey`, or null while its first page is being read. */
export function useGalleryAnnouncer(filtersKey: string, countText: string | null): GalleryAnnouncer {
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState<Pending | null>(null)
  if (pending && pending.filtersKey === filtersKey && countText !== null) {
    setPending(null)
    setMessage(countText)
  }
  return { message, filtersChanged: (key) => setPending({ filtersKey: key }), say: setMessage }
}
