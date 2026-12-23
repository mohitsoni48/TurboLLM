// What a refused transfer address request says to the user. Saving through an address is lib/save-from-address.ts.
import { GalleryRefusal } from '../../lib/mggl-api'
import type { MgenText } from '../mgen-strings'

/** The text for a refused download or view address: deleted, the media host unreachable, or not allowed. */
export function addressRefusalText(t: MgenText, error: unknown): string {
  if (!(error instanceof GalleryRefusal)) return error instanceof Error ? error.message : String(error)
  if (error.category === 'deleted' || error.status === 404 || error.status === 410) return t('mgen.media.deleted')
  if (error.category === 'host_unreachable') return t('mgen.media.host_unreachable', { machine: error.details.machine ?? '' })
  if (error.status === 403) return t('mgen.error.permission_denied', { capability: 'media:generate' })
  return error.message
}
