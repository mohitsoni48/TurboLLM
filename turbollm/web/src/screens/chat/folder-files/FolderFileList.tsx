// A chat folder's files (GitHub #341): pick or drop to upload, click to preview, delete after a confirm, and the
// folder's total against its caps. In the read-only share view (ADR-070) every mutating control is left out of the DOM.
import { useRef, useState, type DragEvent } from 'react'
import { FileText, Image as ImageIcon, FileDown, Trash2, Upload } from 'lucide-react'
import type { FolderFile, FolderFilesList } from '@contract/folder-files'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '../../../components/ui/alert-dialog'
import { Button } from '../../../components/ui/button'
import { toast } from '../../../components/ui/sonner'
import { ApiError } from '../../../lib/api'
import { useConversationMutations } from '../../../lib/chat-queries'
import { cn } from '../../../lib/utils'

/** The extensions a folder accepts (the daemon's file-type-policy.ts decides; this only narrows the picker). */
const ACCEPTED_EXTS = [
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini', 'log', 'xml', 'html', 'css',
  'js', 'jsx', 'mjs', 'ts', 'tsx', 'py', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'rb', 'php', 'sh',
  'ps1', 'sql', 'swift', 'lua', 'r', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'pdf',
]
const ACCEPT = ACCEPTED_EXTS.map((ext) => `.${ext}`).join(',')

const KB = 1024
const MB = 1024 * 1024

interface FolderFileListProps {
  folderId: string
  list: FolderFilesList
  selectedFileId: string | null
  onSelect: (fileId: string | null) => void
  isDesktop: boolean
  readOnly: boolean
}

export function FolderFileList({ folderId, list, selectedFileId, onSelect, isDesktop, readOnly }: FolderFileListProps) {
  const upload = useFolderFileUpload(folderId, onSelect)
  const [pendingDelete, setPendingDelete] = useState<FolderFile | null>(null)
  const { deleteFolderFile } = useConversationMutations()

  const confirmDelete = (file: FolderFile) => {
    deleteFolderFile.mutate({ folderId, fileId: file.id }, {
      onSuccess: () => { if (file.id === selectedFileId) onSelect(null) },
      onError: showMutationFailure,
    })
  }

  return (
    <div className="flex min-h-0 flex-col">
      {!readOnly && <UploadButton onPick={upload} />}
      <ul className="min-h-0 overflow-y-auto">
        {list.files.map((file) => (
          <FileRow
            key={file.id}
            file={file}
            selected={file.id === selectedFileId}
            onSelect={() => onSelect(file.id)}
            onDelete={readOnly ? undefined : () => setPendingDelete(file)}
          />
        ))}
      </ul>
      {!readOnly && isDesktop && <DropZone onDrop={upload} />}
      <p className="border-t border-border px-3 py-2 text-[12px] text-muted">{folderTotal(list)}</p>
      {!readOnly && (
        <DeleteFileDialog
          file={pendingDelete}
          onCancel={() => setPendingDelete(null)}
          onConfirm={(file) => { confirmDelete(file); setPendingDelete(null) }}
        />
      )}
    </div>
  )
}

/** Uploads picked or dropped files, toasts each refusal, and selects the first file stored. */
function useFolderFileUpload(folderId: string, onSelect: (fileId: string) => void) {
  const { uploadFolderFiles } = useConversationMutations()
  return (files: File[]) => {
    if (files.length === 0) return
    uploadFolderFiles.mutate({ folderId, files }, {
      onSuccess: (result) => {
        for (const refusal of result.refused) toast.error(refusal.message)
        if (result.stored[0]) onSelect(result.stored[0].id)
      },
      onError: showMutationFailure,
    })
  }
}

function showMutationFailure(e: unknown): void {
  toast.error(e instanceof ApiError ? e.message : 'That did not work. Try again.')
}

function UploadButton({ onPick }: { onPick: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="border-b border-border px-3 py-2">
      <Button variant="outline" size="sm" onClick={() => input.current?.click()}>
        <Upload size={14} /> Upload
      </Button>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        className="hidden"
        onChange={(e) => {
          onPick(Array.from(e.target.files ?? []))
          e.target.value = ''
        }}
      />
    </div>
  )
}

function DropZone({ onDrop }: { onDrop: (files: File[]) => void }) {
  const [over, setOver] = useState(false)
  const accept = (e: DragEvent<HTMLDivElement>) => { e.preventDefault(); setOver(true) }
  return (
    <div
      onDragOver={accept}
      onDragEnter={accept}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        onDrop(Array.from(e.dataTransfer?.files ?? []))
      }}
      className={cn(
        'm-3 rounded-md border border-dashed border-border px-3 py-4 text-center text-[12px] text-muted',
        over && 'border-accent bg-panel-2',
      )}
    >
      Drop files here
    </div>
  )
}

function FileRow({ file, selected, onSelect, onDelete }: {
  file: FolderFile
  selected: boolean
  onSelect: () => void
  onDelete?: () => void
}) {
  return (
    <li className={cn('group flex items-center gap-1 px-2', selected && 'bg-panel-2')}>
      <button type="button" onClick={onSelect} className="flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-1.5 text-left">
        <FileKindIcon kind={file.kind} />
        <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{file.name}</span>
        <span className="shrink-0 text-[12px] text-muted">{formatFileSize(file.sizeBytes)}</span>
      </button>
      {onDelete && (
        <Button variant="ghost" size="iconSm" onClick={onDelete} aria-label={`Delete ${file.name}`}>
          <Trash2 size={14} />
        </Button>
      )}
    </li>
  )
}

function FileKindIcon({ kind }: { kind: FolderFile['kind'] }) {
  if (kind === 'image') return <ImageIcon size={14} className="shrink-0 text-muted" />
  if (kind === 'pdf') return <FileDown size={14} className="shrink-0 text-muted" />
  return <FileText size={14} className="shrink-0 text-muted" />
}

function DeleteFileDialog({ file, onCancel, onConfirm }: {
  file: FolderFile | null
  onCancel: () => void
  onConfirm: (file: FolderFile) => void
}) {
  return (
    <AlertDialog open={!!file} onOpenChange={(open) => { if (!open) onCancel() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this file?</AlertDialogTitle>
          <AlertDialogDescription>
            <span className="font-medium text-ink">{file?.name}</span> is removed from the folder. Chats keep their
            messages.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => { if (file) onConfirm(file) }}>Delete</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function folderTotal(list: FolderFilesList): string {
  const { maxFiles, maxFolderBytes } = list.limits
  return `${list.files.length} of ${maxFiles} files · ${oneDecimal(list.totalBytes / MB)} of ${oneDecimal(maxFolderBytes / MB)} MB`
}

/** Bytes as B, KB or MB with at most one decimal. */
export function formatFileSize(bytes: number): string {
  if (bytes < KB) return `${bytes} B`
  if (bytes < MB) return `${oneDecimal(bytes / KB)} KB`
  return `${oneDecimal(bytes / MB)} MB`
}

function oneDecimal(n: number): string {
  return String(Math.round(n * 10) / 10)
}
