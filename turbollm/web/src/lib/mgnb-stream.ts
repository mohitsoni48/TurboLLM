// media-generation/nsfw-blur's events of the one event stream (live-events.ts; plan section 5.2): `mgnb.state` carries
// the setting and the classifier state into the media status the blur wrappers and Settings read, and `media.verdict`
// carries an item's final verdict into every record the page holds of it, so each shown item changes in place
// (MGNB-C-002.2, MGNB-C-007.4, MGNB-C-011.2).
import type { MediaGenerationStatus, MediaNsfwStatus } from '@contract/media-status'
import type { NsfwVerdictNotice } from '@contract/media-nsfw'
import type { QueryClient } from '@tanstack/react-query'
import { patchMediaRecord } from './mggl-stream'
import { mgenKeys } from './mgen-stream'

const VERDICTS = new Set(['pending', 'safe', 'flagged', 'unchecked'])

/** Whether a message of the event stream is one of media-generation/nsfw-blur's. */
export function isMgnbEvent(event: string): boolean {
  return event === 'media.verdict' || event.startsWith('mgnb.')
}

export function applyMgnbEvent(qc: QueryClient, event: string, data: string): void {
  const parsed = parse(data)
  if (!parsed) return
  if (event === 'mgnb.state') applyState(qc, parsed as MediaNsfwStatus)
  if (event === 'media.verdict') applyVerdict(qc, parsed as Partial<NsfwVerdictNotice>)
}

/** The setting and classifier state, into the status (a status not read yet takes it from its own read). */
function applyState(qc: QueryClient, nsfw: MediaNsfwStatus): void {
  if (typeof nsfw.blur !== 'boolean' || !nsfw.classifier || typeof nsfw.classifier !== 'object') return
  qc.setQueryData<MediaGenerationStatus>(mgenKeys.status, (status) => (status ? { ...status, nsfw } : status))
}

function applyVerdict(qc: QueryClient, notice: Partial<NsfwVerdictNotice>): void {
  if (typeof notice.id !== 'string' || !VERDICTS.has(String(notice.verdict))) return
  patchMediaRecord(qc, notice.id, { nsfw_verdict: notice.verdict, nsfw_reason: notice.reason ?? '' })
}

function parse(data: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(data)
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}
