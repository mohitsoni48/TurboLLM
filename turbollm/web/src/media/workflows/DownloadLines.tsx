// A mode's download set in its card body (MGWF-C-023-027, MGWF-C-074): the set percent as the daemon sends it (never
// lower than before, domain/set-progress.ts) with Cancel download for the set, and one line per file with
// progress, speed, status and its actions (Pause, Resume, Cancel download, Try again), each posting the set action.
import type { DownloadFile, DownloadSet, WorkflowMode } from '@contract/media-workflows'
import { Button } from '../../components/ui/button'
import { workflowApi } from '../../lib/mgwf-api'
import { type MgwfText, useMgwfText } from './mgwf-text'

type SetAction = 'pause' | 'resume' | 'cancel' | 'retry'

export function DownloadLines({ mode, set, mayWrite }: { mode: WorkflowMode; set: DownloadSet; mayWrite: boolean }) {
  const text = useMgwfText()
  const act = (action: SetAction) => {
    workflowApi.downloadAction(mode, action).catch((error: unknown) => console.warn(`[mgwf] the ${action} of ${mode}'s download failed`, error))
  }
  const cancellable = mayWrite && (set.state === 'downloading' || set.state === 'paused')
  return (
    <div className="flex flex-col gap-1.5">
      <div data-testid="mgwf.row.set_progress" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted">
        <span>{text.t('mgwf.download.progress', { received: text.size(set.received), total: text.size(set.total), percent: text.percent(set.percent) })}</span>
        {cancellable && <ActionButton testId="mgwf.download.cancel" label={text.t('mgwf.download.cancel')} onClick={() => act('cancel')} />}
      </div>
      <ul className="flex flex-col gap-1">
        {set.files.map((file) => (
          <FileLine key={file.downloadId} file={file} text={text} onAction={mayWrite ? act : null} />
        ))}
      </ul>
    </div>
  )
}

function FileLine({ file, text, onAction }: { file: DownloadFile; text: MgwfText; onAction: ((action: SetAction) => void) | null }) {
  const percent = file.total > 0 ? (file.received / file.total) * 100 : 0
  return (
    <li data-testid="mgwf.download.file" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink">
      <span className="font-medium">{file.name}</span>
      <span data-testid="mgwf.download.progress">
        {text.t('mgwf.download.progress', { received: text.size(file.received), total: text.size(file.total), percent: text.percent(percent) })}
      </span>
      <span data-testid="mgwf.download.speed" className="text-muted">
        {text.t('mgwf.download.speed', { rate: text.size(file.bytesPerSec) })}
      </span>
      <span data-testid="mgwf.download.status">{statusText(file, text)}</span>
      {onAction && <FileActions file={file} text={text} onAction={onAction} />}
    </li>
  )
}

function FileActions({ file, text, onAction }: { file: DownloadFile; text: MgwfText; onAction: (action: SetAction) => void }) {
  const running = file.state === 'downloading' || file.state === 'queued'
  return (
    <span className="flex gap-1.5">
      {running && <ActionButton testId="mgwf.download.pause" label={text.t('mgwf.download.pause')} onClick={() => onAction('pause')} />}
      {file.state === 'paused' && <ActionButton testId="mgwf.download.resume" label={text.t('mgwf.download.resume')} onClick={() => onAction('resume')} />}
      {file.state === 'failed' && <ActionButton testId="mgwf.download.retry" label={text.t('mgwf.download.retry')} onClick={() => onAction('retry')} />}
    </span>
  )
}

function ActionButton({ testId, label, onClick }: { testId: string; label: string; onClick: () => void }) {
  return (
    <Button data-testid={testId} size="sm" variant="outline" onClick={onClick}>
      {label}
    </Button>
  )
}

/** The status of a file line: paused, the failure with its reason, or nothing while it runs. */
export function statusText(file: DownloadFile, text: MgwfText): string {
  if (file.state === 'paused') return text.t('mgwf.download.paused')
  if (file.state !== 'failed') return ''
  return text.t('mgwf.download.failed', { reason: failureReason(file, text) })
}

function failureReason(file: DownloadFile, text: MgwfText): string {
  if (file.failure === 'checksum') return text.t('mgwf.download.checksum', { name: file.name })
  if (file.failure === 'network') return text.t('mgwf.download.network')
  if (file.failure === 'insufficient_disk') return text.t('mgwf.download.insufficient_disk', { need: text.size(file.total - file.received), free: '' })
  return file.failure ?? ''
}
