// A file's type sniffed from its first bytes, never from its name or declared type (MGEN-C-113). Inputs accept only
// `value:mgen.input.types`; backend outputs and registered files accept any image or video type.
import { MGEN_LIMITS } from './values'

export type ContentPurpose = 'input' | 'output' | 'register'

export const UNKNOWN_TYPE = 'unknown'

/** The number of leading bytes sniffing needs. */
export const SNIFF_BYTES = 16

interface Signature {
  type: string
  matches(head: Uint8Array): boolean
}

const SIGNATURES: Signature[] = [
  { type: 'image/png', matches: (h) => startsWith(h, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { type: 'image/jpeg', matches: (h) => startsWith(h, [0xff, 0xd8, 0xff]) },
  { type: 'image/gif', matches: (h) => ascii(h, 0, 'GIF87a') || ascii(h, 0, 'GIF89a') },
  { type: 'image/webp', matches: (h) => ascii(h, 0, 'RIFF') && ascii(h, 8, 'WEBP') },
  { type: 'video/mp4', matches: (h) => ascii(h, 4, 'ftyp') },
  { type: 'video/webm', matches: (h) => startsWith(h, [0x1a, 0x45, 0xdf, 0xa3]) },
]

/** The content type of a file from its leading bytes, or `unknown`. */
export function sniffContentType(head: Uint8Array): string {
  return SIGNATURES.find((signature) => signature.matches(head))?.type ?? UNKNOWN_TYPE
}

/** Whether a sniffed type is accepted for this purpose. */
export function isAcceptedContent(type: string, purpose: ContentPurpose): boolean {
  if (purpose === 'input') return MGEN_LIMITS.inputTypes.includes(type)
  return type.startsWith('image/') || type.startsWith('video/')
}

/** `image` or `video` for an accepted media type. */
export function mediaKind(type: string): 'image' | 'video' {
  return type.startsWith('video/') ? 'video' : 'image'
}

function startsWith(head: Uint8Array, bytes: number[]): boolean {
  return head.length >= bytes.length && bytes.every((byte, index) => head[index] === byte)
}

function ascii(head: Uint8Array, offset: number, text: string): boolean {
  if (head.length < offset + text.length) return false
  return [...text].every((char, index) => head[offset + index] === char.charCodeAt(0))
}
