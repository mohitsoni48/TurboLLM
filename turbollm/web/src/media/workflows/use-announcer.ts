// The section's polite live region (MGWF-C-072.3, MGWF-C-072.4): one message at a time for a download that starts,
// finishes or fails and for a finished removal, never for progress. Each download event is compared with the last one
// of its mode, so a message is said once.
import type { DownloadEvent, WorkflowMode } from '@contract/media-workflows'
import { useEffect, useRef, useState } from 'react'
import type { DownloadsByMode } from '../../lib/mgwf-stream'
import { statusText } from './DownloadLines'
import { MODE_ORDER, type MgwfText } from './mgwf-text'

export function useAnnouncer(downloads: DownloadsByMode | undefined, text: MgwfText): { message: string; announce(message: string): void } {
  const [message, setMessage] = useState('')
  const seen = useRef<Partial<Record<WorkflowMode, DownloadEvent>>>({})
  useEffect(() => {
    for (const mode of MODE_ORDER) {
      const event = downloads?.[mode]
      if (!event || seen.current[mode] === event) continue
      const said = announcementFor(mode, seen.current[mode], event, text)
      seen.current[mode] = event
      if (said) setMessage(said)
    }
  }, [downloads, text])
  return { message, announce: setMessage }
}

function announcementFor(mode: WorkflowMode, before: DownloadEvent | undefined, now: DownloadEvent, text: MgwfText): string | null {
  if (now.set.state === 'done' && before?.set.state !== 'done') return text.t('mgwf.download.done', { mode: text.mode(mode) })
  const failed = now.files.find((file) => file.state === 'failed' && !before?.files.some((b) => b.downloadId === file.downloadId && b.state === 'failed'))
  if (failed) return statusText(failed, text)
  if (!before) return `${text.mode(mode)}: ${text.t('mgwf.download.progress', { received: text.size(now.set.received), total: text.size(now.set.total), percent: text.percent(now.set.percent) })}`
  return null
}
