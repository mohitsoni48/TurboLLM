// Settings > Media generation > Workflows (MGWF-C-001, MGWF-C-011, MGWF-C-040, MGWF-C-072, MGWF-W-001): the four mode
// rows from the capabilities read, kept live by the event stream; Import workflow with its hidden file input and the
// drop target (one file only); the dialogs; and the polite live region. Read-only without configuration access, and
// on a forwarding device, where the media host manages workflows.
import type { WorkflowCapabilities, WorkflowCapability, WorkflowMode } from '@contract/media-workflows'
import { type DragEvent, type RefObject, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { workflowApi } from '../../lib/mgwf-api'
import { useWorkflowCapabilities, useWorkflowDownloads } from '../../lib/mgwf-queries'
import { DeleteConfirmDialog } from './DeleteConfirmDialog'
import { DownloadConfirmDialog, failureText } from './DownloadConfirmDialog'
import { MappingDialog } from './MappingDialog'
import { ModeRow, type RowActions } from './ModeRow'
import { MODE_ORDER, useMgwfText } from './mgwf-text'
import { RemoveConfirmDialog } from './RemoveConfirmDialog'
import { useAnnouncer } from './use-announcer'
import { useSectionDialogs } from './use-section-dialogs'
import { useWorkflowAccess } from './use-workflow-access'

export function WorkflowsSection() {
  const text = useMgwfText()
  const capabilities = useWorkflowCapabilities()
  const downloads = useWorkflowDownloads()
  const access = useWorkflowAccess(capabilities.data?.host)
  const announcer = useAnnouncer(downloads.data, text)
  const [notice, setNotice] = useState<string | null>(null)
  const [removed, setRemoved] = useState<Partial<Record<WorkflowMode, string>>>({})
  const fileInput = useRef<HTMLInputElement>(null)
  const dialogs = useSectionDialogs((error) => setNotice(failureText(text, error)))
  const mayWrite = access === 'write'
  const read = capabilities.data

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault()
    if (!mayWrite) return
    const files = [...event.dataTransfer.files]
    const items = [...(event.dataTransfer.items ?? [])]
    const folder = items.some((item) => item.webkitGetAsEntry?.()?.isDirectory)
    if (files.length !== 1 || folder) return setNotice(text.t('mgwf.import.drop_one_file'))
    setNotice(null)
    dialogs.takeFile(files[0])
  }

  const rowActions = (mode: WorkflowMode): RowActions => ({
    recheck: () => void workflowApi.recheck().catch((error: unknown) => setNotice(failureText(text, error))),
    download: () => dialogs.open({ kind: 'download', mode }),
    removeModels: () => dialogs.open({ kind: 'remove', mode }),
    item: (workflow: WorkflowCapability) => ({
      choose: () => void workflowApi.chooseActive(mode, workflow.id).catch((error: unknown) => setNotice(failureText(text, error))),
      edit: () => dialogs.edit(mode, workflow),
      replace: () => {
        dialogs.replaceNext(mode, workflow)
        fileInput.current?.click()
      },
      remove: () => dialogs.open({ kind: 'delete', mode, workflow }),
    }),
  })

  return (
    // A region rather than a <section>: the parent's Settings tests hold `main section` to the backend section alone.
    <div role="region" data-testid="mgwf.section" aria-label={text.t('mgwf.settings.title')} className="mt-6 flex flex-col gap-3" onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
      <div className="flex items-center gap-3">
        <h2 className="text-[15px] font-semibold text-ink">{text.t('mgwf.settings.title')}</h2>
        {mayWrite && <ImportControls fileInput={fileInput} label={text.t('mgwf.import.action')} onFile={dialogs.takeFile} />}
      </div>
      {read?.host && (
        <p data-testid="mgwf.managed_on_host" className="text-[12px] text-muted">
          {text.t('mgwf.managed_on_host', { machine: read.host })}
        </p>
      )}
      {notice && (
        <p data-testid="mgwf.import.drop_message" className="text-[12px] text-[var(--err)]">
          {notice}
        </p>
      )}
      <div aria-live="polite" className="sr-only">
        {announcer.message}
      </div>
      {read && access !== 'unknown' && <Rows read={read} downloads={downloads.data} removed={removed} actions={mayWrite ? rowActions : null} />}
      <SectionDialogs
        dialogs={dialogs}
        onRemoved={(mode, freed) => {
          const said = text.t('mgwf.remove.done', { size: text.size(freed) })
          setRemoved((current) => ({ ...current, [mode]: said }))
          announcer.announce(said)
        }}
      />
    </div>
  )
}

function ImportControls({ fileInput, label, onFile }: { fileInput: RefObject<HTMLInputElement | null>; label: string; onFile(file: File): void }) {
  return (
    <>
      <Button data-testid="mgwf.import.action" size="sm" onClick={() => fileInput.current?.click()}>
        {label}
      </Button>
      <input
        ref={fileInput}
        data-testid="mgwf.import.file_input"
        type="file"
        accept="application/json,.json"
        aria-label={label}
        className="hidden"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) onFile(file)
        }}
      />
    </>
  )
}

function Rows({ read, downloads, removed, actions }: { read: WorkflowCapabilities; downloads: ReturnType<typeof useWorkflowDownloads>['data']; removed: Partial<Record<WorkflowMode, string>>; actions: ((mode: WorkflowMode) => RowActions) | null }) {
  return (
    <div className="flex flex-col gap-3">
      {MODE_ORDER.map((mode) => {
        const event = downloads?.[mode]
        const download = event ? { ...event.set, files: event.files } : read.modes[mode].models.download
        return <ModeRow key={mode} mode={mode} capabilities={read.modes[mode]} download={download} removedNote={removed[mode] ?? null} actions={actions ? actions(mode) : null} />
      })}
    </div>
  )
}

function SectionDialogs({ dialogs, onRemoved }: { dialogs: ReturnType<typeof useSectionDialogs>; onRemoved(mode: WorkflowMode, freed: number): void }) {
  const dialog = dialogs.dialog
  if (!dialog) return null
  if (dialog.kind === 'mapping') return <MappingDialog target={dialog.target} onClose={dialogs.close} />
  if (dialog.kind === 'download') return <DownloadConfirmDialog mode={dialog.mode} onClose={dialogs.close} />
  if (dialog.kind === 'remove') return <RemoveConfirmDialog mode={dialog.mode} onClose={dialogs.close} onRemoved={(freed) => onRemoved(dialog.mode, freed)} />
  return <DeleteConfirmDialog workflow={dialog.workflow} mode={dialog.mode} onClose={dialogs.close} />
}
