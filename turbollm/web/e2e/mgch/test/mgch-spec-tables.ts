// What the media-generation/chat browser checks take from the approved spec rather than typing it: UI text from the
// Strings tables (chat-vectors.ts `chatText`), `value:mgch.result.max_height_px` from common.md's Values table, and the
// web client's own Details read deadline (the held read of flow:mgch-details-failure fails at it).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export { chatText } from '../../../../src/chat/media/test/test-support/chat-vectors'

const CHAT_COMMON = fileURLToPath(new URL('../../../../../specs/media-generation/chat/common.md', import.meta.url))
const MGCH_API = fileURLToPath(new URL('../../../src/lib/mgch-api.ts', import.meta.url))

/** `value:<key>` of the chat spec's Values table, as a number. */
export function chatValue(key: string): number {
  const row = new RegExp(`^\\| \`value:${key.replace(/\./g, '\\.')}\` \\| ([^|]+) \\|`, 'm').exec(readFileSync(CHAT_COMMON, 'utf8'))
  const value = Number(row?.[1].trim())
  if (!Number.isFinite(value)) throw new Error(`common.md has no numeric value:${key}`)
  return value
}

/** The web client's read deadline (`READ_DEADLINE_MS` of web/src/lib/mgch-api.ts, not exported there). */
export function clientReadDeadlineMs(): number {
  const declared = /const READ_DEADLINE_MS = ([\d_]+)/.exec(readFileSync(MGCH_API, 'utf8'))
  if (!declared) throw new Error('web/src/lib/mgch-api.ts declares no READ_DEADLINE_MS')
  return Number(declared[1].replace(/_/g, ''))
}
