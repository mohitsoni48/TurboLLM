// What a waiting reply shows (MGCH-C-050, MGCH-C-052, MGCH-C-056): the jobs left while jobs remain, the reload text
// naming the model while the queue phase is `reloading`, and one notice per failure ahead. A wait never ends by
// itself here: a reload failure ends the turn through the reply's error display (MGCH-C-053).
import type { KeyedText } from './keyed-text'

export interface ModelWaitShown {
  waiting: boolean
  phase: 'idle' | 'running' | 'reloading'
  jobsLeft: number
  model: string
}

export interface WaitDisplay {
  text: KeyedText | null
  notices: KeyedText[]
  ended: boolean
}

export function waitDisplay(wait: ModelWaitShown, failuresAhead: readonly string[]): WaitDisplay {
  const notices = failuresAhead.map((reason) => ({ key: 'mgch.wait.failed_ahead', args: { reason } }))
  if (!wait.waiting) return { text: null, notices, ended: false }
  const text: KeyedText = wait.phase === 'reloading'
    ? { key: 'mgen.stage.reloading', args: { model: wait.model } }
    : { key: 'mgen.chat.waiting_for_media', args: { count: wait.jobsLeft } }
  return { text, notices, ended: false }
}
