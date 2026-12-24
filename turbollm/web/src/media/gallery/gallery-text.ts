// What the gallery says about an item, a delete and the storage it uses (MGGL-C-008, MGGL-C-009, MGGL-C-050.6/.7,
// MGGL-C-060.1, MGGL-C-061): every text from a string key, numbers, sizes and dates in the locale's format. Pure.
import type { GalleryItem, GalleryItemAnswer, GalleryMediaRecord } from '@contract/media-gallery'
import type { MediaStorageSummary } from '@contract/media-status'
import { fillTemplate, formatSize, type MgenText } from '../mgen-strings'
import type { MgglCountText } from './count-text'
import { isDeletedItem, kindOf } from './gallery-list'

export function typeWord(t: MgenText, item: Pick<GalleryMediaRecord, 'media_type' | 'mode'>): string {
  return t(`mggl.type.${kindOf(item)}`)
}

/** The mode's name, or null for an item registered with no mode. */
export function modeName(t: MgenText, mode: string | null): string | null {
  return mode === null ? null : t(`mggl.mode.${mode}`)
}

/** The text of `key` with the parts an item lacks left out: a placeholder whose value is null goes, together with the
 *  separator before it (or after it, when it opens the text). An item registered with no mode or prompt names only
 *  what it has (gallery SPEC-FEEDBACK SF-58). */
export function textWithoutMissing(t: MgenText, key: string, values: Record<string, string | null>): string {
  const present: Record<string, string> = {}
  let template = t(key)
  for (const [name, value] of Object.entries(values)) {
    if (value === null) template = withoutPlaceholder(template, name)
    else present[name] = value
  }
  return fillTemplate(template, present)
}

const SEPARATOR = String.raw`[\s,:;]*`

function withoutPlaceholder(template: string, name: string): string {
  const placeholder = String.raw`\{${name}\}`
  const leading = new RegExp(`^${placeholder}${SEPARATOR}`)
  return leading.test(template) ? template.replace(leading, '') : template.replace(new RegExp(`${SEPARATOR}${placeholder}`), '')
}

export function durationText(count: MgglCountText, seconds: number): string {
  return count('mggl.tile.duration', Math.round(seconds))
}

/** The day an item was made, as the locale writes a date. */
export function dayText(createdAt: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(createdAt))
}

/** The moment an item was made, date and time, as the locale writes them. */
export function momentText(createdAt: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(createdAt))
}

/** A tile's accessible name: type, mode, prompt and date, then the duration for a video (MGGL-C-060.1). */
export function tileLabel(t: MgenText, count: MgglCountText, item: GalleryMediaRecord, locale: string): string {
  const label = textWithoutMissing(t, 'mggl.tile.label', { type: typeWord(t, item), mode: modeName(t, item.mode), prompt: item.prompt, date: dayText(item.created_at, locale) })
  return kindOf(item) === 'video' && item.duration_s !== null ? `${label}, ${durationText(count, item.duration_s)}` : label
}

/** The device or API origin a tile names; none for an item made in a chat (MGGL-C-001.4). */
export function originText(t: MgenText, item: GalleryItem): string | null {
  return item.origin_label === null ? null : t(item.origin_label.origin_key, item.origin_label.origin_params)
}

export interface DeleteConfirm {
  title: string
  body: string
}

/** The confirmation's title and body for the items to delete (MGGL-C-008.1, .4, .8, .9). */
export function deleteConfirm(t: MgenText, count: MgglCountText, items: GalleryItemAnswer[]): DeleteConfirm {
  if (items.length !== 1) return { title: count('mggl.delete.title_many', items.length), body: t('mggl.delete.body_many') }
  const item = items[0]
  return { title: t('mggl.delete.title_one', { type: typeWord(t, item) }), body: oneItemBody(t, count, item) }
}

function oneItemBody(t: MgenText, count: MgglCountText, item: GalleryItemAnswer): string {
  if (isDeletedItem(item)) return t('mggl.delete.body_no_chat')
  const chats = item.referencing_chats.count
  if (chats === 0) return t('mggl.delete.body_no_chat')
  if (chats === 1) return t('mggl.delete.body_one', { chat: item.referencing_chats.title ?? item.chat?.title ?? '' })
  return count('mggl.delete.body_count', chats)
}

export interface StorageState {
  summary: MediaStorageSummary | undefined
  /** The media host's name on a forwarding device, else null. */
  machine: string | null
  /** The forwarding device cannot reach its media host. */
  hostUnreachable: boolean
}

/** The storage figure (MGGL-C-009, MGGL-C-050.6, .7): the parent summary, naming the media host on a forwarding
 *  device, and no size at all while that host cannot be reached. Null until the summary is read. */
export function storageFigure(t: MgenText, count: MgglCountText, state: StorageState, locale: string): string | null {
  if (state.machine !== null && state.hostUnreachable) return t('mgen.media.host_unreachable', { machine: state.machine })
  if (!state.summary) return null
  const size = formatSize(state.summary.total.bytes, locale)
  const items = state.summary.total.count
  return state.machine !== null ? count('mggl.storage_remote', items, { size, machine: state.machine }) : count('mggl.storage', items, { size })
}
