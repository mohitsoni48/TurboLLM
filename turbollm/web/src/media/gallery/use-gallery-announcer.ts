// The gallery's polite announcements (MGGL-C-060.4, MGGL-C-063.3): the result count once per filter change, said when
// the changed filters' first page is read, and the number of items a delete removed. Nothing else is said, so a count
// that changes by paging or by a notice is shown but not announced. Each announcement is a new one, also when its text
// equals the one before (SB-1): the live region renders it keyed by `sequence`, so its content is replaced.
import { useState } from 'react'

interface Pending {
  /** The filters whose count is to be said once read. */
  filtersKey: string
}

export interface Announcement {
  text: string
  /** Grows with every announcement, so an equal text is still a change of the live region. */
  sequence: number
}

export interface GalleryAnnouncer {
  announcement: Announcement
  /** The filters changed to `filtersKey`: their count is said once it is read. */
  filtersChanged(filtersKey: string): void
  say(text: string): void
}

const SILENT: Announcement = { text: '', sequence: 0 }

/** `countText` is the result count of `filtersKey`, or null while its first page is being read. */
export function useGalleryAnnouncer(filtersKey: string, countText: string | null): GalleryAnnouncer {
  const [announcement, setAnnouncement] = useState<Announcement>(SILENT)
  const [pending, setPending] = useState<Pending | null>(null)
  const say = (text: string) => setAnnouncement((previous) => ({ text, sequence: previous.sequence + 1 }))
  if (pending && pending.filtersKey === filtersKey && countText !== null) {
    setPending(null)
    say(countText)
  }
  return { announcement, filtersChanged: (key) => setPending({ filtersKey: key }), say }
}
