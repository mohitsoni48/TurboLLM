// Reads a with-media export as the fixtures tool's `--inspect` does (checks.md, gallery fixtures): its form, its chat
// file and each entry's name, method, sizes and SHA-256, in archive order, so a test compares an export by value. Also
// the text-only form, which is JSON.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { inflateRawSync } from 'node:zlib'

export const CHAT_ENTRY = 'chat.turbollm-chat.json'
const STORED = 0
const DEFLATED = 8

export interface ArchiveEntry {
  name: string
  method: number
  declaredBytes: number
  offset: number
  data: Buffer
  sha256: string
}

export interface MediaDescription {
  type: string
  mode: string | null
  prompt: string | null
  created: string
  deleted?: boolean
  entry?: string
  bytes?: number
  sha256?: string
}

export interface ExportedMessage {
  role: string
  content: string
  media?: MediaDescription[]
  tool_calls?: Record<string, unknown>[]
  transcript?: string
  [key: string]: unknown
}

export interface ChatFile {
  format: string
  files_included: false | 'generated_media'
  title: string
  messages: ExportedMessage[]
  [key: string]: unknown
}

export interface InspectedExport {
  form: 'text' | 'media'
  chat: ChatFile
  /** Every entry but the chat file, in archive order. */
  entries: ArchiveEntry[]
  firstEntry: string | null
  compressed: boolean
}

export function inspectExport(bytes: Buffer): InspectedExport {
  if (bytes.subarray(0, 4).toString('latin1') !== 'PK\x03\x04') {
    return { form: 'text', chat: JSON.parse(bytes.toString('utf8')) as ChatFile, entries: [], firstEntry: null, compressed: false }
  }
  const all = readArchive(bytes).sort((a, b) => a.offset - b.offset)
  const chat = all.find((entry) => entry.name === CHAT_ENTRY)
  assert.ok(chat, `the archive holds no ${CHAT_ENTRY}; entries: ${all.map((e) => e.name).join(', ')}`)
  return {
    form: 'media',
    chat: JSON.parse(chat.data.toString('utf8')) as ChatFile,
    entries: all.filter((entry) => entry.name !== CHAT_ENTRY),
    firstEntry: all[0]?.name ?? null,
    compressed: all.some((entry) => entry.method !== STORED),
  }
}

/** Every entry of a zip archive held in memory, from its central directory (Zip64 records honoured). */
export function readArchive(bytes: Buffer): ArchiveEntry[] {
  const directory = centralDirectory(bytes)
  const entries: ArchiveEntry[] = []
  let at = directory.offset
  for (let n = 0; n < directory.count; n++) {
    assert.equal(bytes.readUInt32LE(at), 0x02014b50, `central directory record ${n} has no signature`)
    const method = bytes.readUInt16LE(at + 10)
    let compressed = bytes.readUInt32LE(at + 20)
    let declared = bytes.readUInt32LE(at + 24)
    const nameLength = bytes.readUInt16LE(at + 28)
    const extraLength = bytes.readUInt16LE(at + 30)
    const commentLength = bytes.readUInt16LE(at + 32)
    let local = bytes.readUInt32LE(at + 42)
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8')
    const zip64 = zip64Fields(bytes.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength))
    if (declared === 0xffffffff) declared = Number(zip64.shift())
    if (compressed === 0xffffffff) compressed = Number(zip64.shift())
    if (local === 0xffffffff) local = Number(zip64.shift())
    const dataStart = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)
    const raw = bytes.subarray(dataStart, dataStart + compressed)
    const data = method === DEFLATED ? inflateRawSync(raw) : Buffer.from(raw)
    entries.push({ name, method, declaredBytes: declared, offset: local, data, sha256: createHash('sha256').update(data).digest('hex') })
    at += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

function centralDirectory(bytes: Buffer): { offset: number; count: number } {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.ok(end >= 0, 'the archive has no end of central directory record')
  let count = bytes.readUInt16LE(end + 10)
  let offset = bytes.readUInt32LE(end + 16)
  if (count === 0xffff || offset === 0xffffffff) {
    const locator = end - 20
    assert.equal(bytes.readUInt32LE(locator), 0x07064b50, 'a Zip64 end record is needed but has no locator')
    const record = Number(bytes.readBigUInt64LE(locator + 8))
    count = Number(bytes.readBigUInt64LE(record + 32))
    offset = Number(bytes.readBigUInt64LE(record + 48))
  }
  return { offset, count }
}

function zip64Fields(extra: Buffer): bigint[] {
  for (let at = 0; at + 4 <= extra.length; ) {
    const id = extra.readUInt16LE(at)
    const size = extra.readUInt16LE(at + 2)
    if (id === 0x0001) {
      const values: bigint[] = []
      for (let v = at + 4; v + 8 <= at + 4 + size; v += 8) values.push(extra.readBigUInt64LE(v))
      return values
    }
    at += 4 + size
  }
  return []
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Every media description of a chat file, with the message index it sits on. */
export function descriptionsOf(chat: ChatFile): { message: number; description: MediaDescription }[] {
  return chat.messages.flatMap((message, index) => (message.media ?? []).map((description) => ({ message: index, description })))
}
