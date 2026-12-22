// The gallery's refusals beyond the parent's failure body (plan section 5): the same `{ error: { category, code,
// reason } }` shape, with the import limits on `too_large` and the machine on a forwarding refusal of an import.
import type { Context } from 'hono'
import { fillString } from '../strings'
import { GALLERY_VALUES } from './domain/gallery-values'
import { importRefusal } from './domain/import-refusal'

const LIMITS = { max_bytes: GALLERY_VALUES.importMaxBytes, max_entries: GALLERY_VALUES.importMaxEntries }

/** `too_large` with the import limits every export and import is held to (MGGL-C-036, MGGL-C-042). */
export function tooLarge(c: Context): Response {
  const reason = fillString('mggl.import.too_large', { size: '4 GiB', count: GALLERY_VALUES.importMaxEntries })
  return c.json({ error: { category: 'too_large', code: 'mggl.import.too_large', reason }, ...LIMITS }, 413)
}

/** `invalid`: not a TurboLLM chat export (MGGL-C-042.7). */
export function invalidExport(c: Context): Response {
  return c.json({ error: { category: 'invalid', code: 'mggl.import.invalid', reason: fillString('mggl.import.invalid') } }, 400)
}

/** The answer for an item deleted before its address was asked for (MGGL-C-020.4). */
export function deletedRefusal(c: Context): Response {
  return c.json({ error: { category: 'deleted', code: 'mgen.media.deleted', reason: fillString('mgen.media.deleted') } }, 404)
}

/** A with-media export of a chat with no generated media. */
export function noMedia(c: Context): Response {
  return c.json({ error: { category: 'no_media', code: 'mggl.export.no_media', reason: fillString('mggl.export.no_media') } }, 409)
}

/** A forwarding device's import whose media its host cannot store (MGGL-C-053, MGGL-C-110): 409 with the dialog's
 *  string key, the machine where known, and nothing created. */
export function importForwardRefusal(c: Context, category: string, machine: string | undefined): Response {
  const dialog = importRefusal({ category, machine: machine ?? null, registered_so_far: [] })
  const code = dialog.proceed ? 'mggl.import.media_unreachable' : dialog.message
  const params = dialog.proceed ? {} : dialog.params
  const error = { category, code, reason: fillString(code, params), ...(machine ? { machine } : {}) }
  return c.json({ error, ...(machine ? { machine } : {}) }, 409)
}
