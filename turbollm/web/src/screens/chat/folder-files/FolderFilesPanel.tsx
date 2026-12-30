// The chat folder's Files split (GitHub #341): the file list over the selected file's preview. Desktop: a resizable
// column right of the thread. Mobile: a full-screen overlay whose Back (and the hardware Back) closes it.
import { useRef, type ReactNode } from 'react'
import { ArrowLeft, X } from 'lucide-react'
import { Button } from '../../../components/ui/button'
import { useFolderFiles } from '../../../lib/chat-queries'
import { READ_FOLDER_FILE } from '../../../lib/tool-explain'
import { useBackableOverlay } from '../../../lib/use-backable-overlay'
import { FilePreview } from './FilePreview'
import { FolderFileList } from './FolderFileList'
import { PanelResizeHandle } from './PanelResizeHandle'
import { useFolderFilesPanel } from './useFolderFilesPanel'

interface FolderFilesPanelProps {
  folderName: string
  allowedTools?: string[]
  isDesktop: boolean
  readOnly?: boolean
}

export function FolderFilesPanel({ folderName, allowedTools, isDesktop, readOnly = false }: FolderFilesPanelProps) {
  const { open, folderId, close } = useFolderFilesPanel()
  if (!open || !folderId) return null
  const body = (
    <PanelBody folderId={folderId} allowedTools={allowedTools} isDesktop={isDesktop} readOnly={readOnly} />
  )
  if (isDesktop) return <DesktopColumn folderName={folderName} onClose={close}>{body}</DesktopColumn>
  return <MobileOverlay folderName={folderName} onClose={close}>{body}</MobileOverlay>
}

function DesktopColumn({ folderName, onClose, children }: { folderName: string; onClose: () => void; children: ReactNode }) {
  const panelRef = useRef<HTMLElement>(null)
  const { width, setWidth } = useFolderFilesPanel()
  return (
    <>
      <PanelResizeHandle panelRef={panelRef} onCommit={setWidth} />
      <aside
        ref={panelRef}
        style={{ width }}
        aria-label={`Files in ${folderName}`}
        className="flex h-full min-h-0 shrink-0 flex-col border-l border-border bg-panel"
      >
        <header className="flex items-center gap-2 border-b border-border px-3 py-2">
          <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{folderName} · Files</h2>
          <Button variant="ghost" size="iconSm" onClick={onClose} aria-label="Close files panel"><X size={14} /></Button>
        </header>
        {children}
      </aside>
    </>
  )
}

function MobileOverlay({ folderName, onClose, children }: { folderName: string; onClose: () => void; children: ReactNode }) {
  useBackableOverlay(true, onClose)
  return (
    <div role="dialog" aria-modal="true" aria-label={`Files in ${folderName}`} className="fixed inset-0 z-40 flex flex-col bg-panel">
      <header className="flex items-center gap-2 border-b border-border px-2 py-2">
        <Button variant="ghost" size="iconSm" onClick={onClose} aria-label="Back"><ArrowLeft size={16} /></Button>
        <h2 className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">{folderName} · Files</h2>
      </header>
      {children}
    </div>
  )
}

function PanelBody({ folderId, allowedTools, isDesktop, readOnly }: {
  folderId: string
  allowedTools?: string[]
  isDesktop: boolean
  readOnly: boolean
}) {
  const { selectedFileId, select } = useFolderFilesPanel()
  const { data: list, error } = useFolderFiles(folderId)
  const hint = agentHint(allowedTools)
  const selected = list?.files.find((file) => file.id === selectedFileId)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {hint && <p className="border-b border-border px-3 py-2 text-[12px] text-muted">{hint}</p>}
      {error && <p className="px-3 py-2 text-[12px] text-muted">{error.message}</p>}
      {list && (
        <div className="flex max-h-[45%] shrink-0 flex-col overflow-hidden">
          <FolderFileList
            folderId={folderId}
            list={list}
            selectedFileId={selectedFileId}
            onSelect={select}
            isDesktop={isDesktop}
            readOnly={readOnly}
          />
        </div>
      )}
      {selected && (
        <div className="min-h-0 flex-1 overflow-auto border-t border-border">
          <FilePreview folderId={folderId} file={selected} />
        </div>
      )}
    </div>
  )
}

/** Why the model in this chat cannot read the folder's files, when it cannot. Informational only: it changes no policy. */
function agentHint(allowedTools: string[] | undefined): string | null {
  if (allowedTools === undefined || allowedTools.includes(READ_FOLDER_FILE)) return null
  if (allowedTools.length === 0) return 'The Blank agent uses no tools.'
  return "This agent can't read folder files. Add Read folder file to it in Customize → Agents."
}
