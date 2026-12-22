// Saving through a transfer address (MGGL-C-020, MGGL-W-002): the address goes to the browser's download manager as a
// temporary link with a download attribute, so the file never passes through page memory; and what a refused address
// request says to the user.
import { GalleryRefusal } from '../../lib/mggl-api'
import type { MgenText } from '../mgen-strings'

/** Hands `url` to the browser's download manager; the daemon's attachment name names the file. */
export function saveFromAddress(url: string): void {
  const link = document.createElement('a')
  link.setAttribute('href', url)
  link.setAttribute('download', '')
  document.body.appendChild(link)
  link.click()
  link.remove()
}

/** The text for a refused download or view address: deleted, the media host unreachable, or not allowed. */
export function addressRefusalText(t: MgenText, error: unknown): string {
  if (!(error instanceof GalleryRefusal)) return error instanceof Error ? error.message : String(error)
  if (error.category === 'deleted' || error.status === 404 || error.status === 410) return t('mgen.media.deleted')
  if (error.category === 'host_unreachable') return t('mgen.media.host_unreachable', { machine: error.details.machine ?? '' })
  if (error.status === 403) return t('mgen.error.permission_denied', { capability: 'media:generate' })
  return error.message
}
