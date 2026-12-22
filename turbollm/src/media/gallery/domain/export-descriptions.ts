// The media descriptions both export forms carry (MGGL-C-032, MGGL-C-033): type, mode, prompt and creation time per
// generated item of a shown-branch message, `deleted` for a deleted one; the with-media form adds each kept item's
// archive entry under `media/`, its byte size and its SHA-256. Messages off the shown branch are left out.
import { mediaExtension } from './media-extension'

export interface DescribedItem {
  type: 'image' | 'video'
  mode: string | null
  prompt: string | null
  created: string
  deleted: boolean
  bytes: number
  content_type: string
  sha256: string | null
  origin_chat?: string
}

export interface DescribedMessage {
  id: string
  items: DescribedItem[]
  shown_branch: boolean
}

export interface ExportDescriptionsInput {
  form: 'text' | 'media'
  messages: DescribedMessage[]
}

export interface MediaDescription {
  type: 'image' | 'video'
  mode: string | null
  prompt: string | null
  created: string
  deleted?: true
  entry?: string
  bytes?: number
  sha256?: string
}

export interface ExportDescriptionsAnswer {
  files_included: false | 'generated_media'
  messages: { id: string; media?: MediaDescription[] }[]
  entries: number
}

export function exportDescriptions(input: ExportDescriptionsInput): ExportDescriptionsAnswer {
  let entries = 0
  const describe = (item: DescribedItem): MediaDescription => {
    const base: MediaDescription = { type: item.type, mode: item.mode, prompt: item.prompt, created: item.created }
    if (item.deleted) return { ...base, deleted: true }
    if (input.form === 'text') return base
    entries += 1
    const described: MediaDescription = { ...base, entry: `media/${entries}.${mediaExtension(item.content_type)}`, bytes: item.bytes }
    if (item.sha256) described.sha256 = item.sha256
    return described
  }
  const messages = input.messages
    .filter((message) => message.shown_branch)
    .map((message) => (message.items.length === 0 ? { id: message.id } : { id: message.id, media: message.items.map(describe) }))
  return { files_included: input.form === 'media' ? 'generated_media' : false, messages, entries }
}
