// What the chat screen mounts for folder files (GitHub #341), so ChatScreen itself gains no file logic: the header chip
// "<folder> · N files" that toggles the panel, and the panel mount that follows the active chat to its folder.
import { useEffect, useRef } from 'react'
import { Folder as FolderIcon } from 'lucide-react'
import { useFolderFiles, useFolders } from '../../../lib/chat-queries'
import { FolderFilesPanel } from './FolderFilesPanel'
import { useFolderFilesPanel } from './useFolderFilesPanel'

/** Hidden once the folder is gone, deleted here or in another tab, even while the chat still names it. */
export function FolderFilesChip({ folderId }: { folderId: string }) {
  const name = useFolderName(folderId)
  const deleted = useIsDeletedFolder(folderId)
  const { data: list } = useFolderFiles(folderId)
  const toggle = useFolderFilesPanel((panel) => panel.toggle)
  if (deleted) return null
  const label = list ? `${name} · ${fileCount(list.files.length)}` : name
  return (
    <button
      type="button"
      onClick={() => toggle(folderId)}
      title="Show this folder's files"
      className="inline-flex h-8 min-w-0 shrink items-center gap-1.5 rounded-md px-2 text-[12px] text-muted hover:bg-panel-2 hover:text-ink"
    >
      <FolderIcon size={13} className="shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  )
}

/** `activeFolderId`: the active chat's folder, `null` when it is in none, `undefined` while it loads. */
export function ChatFolderFilesPanel({ activeFolderId, allowedTools, isDesktop, readOnly }: {
  activeFolderId: string | null | undefined
  allowedTools?: string[]
  isDesktop: boolean
  readOnly?: boolean
}) {
  useFollowActiveFolder(activeFolderId)
  const shownFolderId = useFolderFilesPanel((panel) => panel.folderId)
  useForgetDeletedFolder(shownFolderId)
  const name = useFolderName(shownFolderId)
  return <FolderFilesPanel folderName={name} allowedTools={allowedTools} isDesktop={isDesktop} readOnly={readOnly} />
}

/** While the panel is open, a switch to a chat in another folder retargets it there; to a chat in none, closes it. Only
 *  a change of the active chat's folder does this, so a folder the sidebar opened stays open. */
function useFollowActiveFolder(activeFolderId: string | null | undefined): void {
  const followed = useRef(activeFolderId)
  useEffect(() => {
    if (activeFolderId === undefined || activeFolderId === followed.current) return
    followed.current = activeFolderId
    const { open, folderId, openFolder, close } = useFolderFilesPanel.getState()
    if (!open || activeFolderId === folderId) return
    if (activeFolderId === null) close()
    else openFolder(activeFolderId)
  }, [activeFolderId])
}

/** A folder deleted while its panel is open (from the sidebar, or another tab) takes the panel and selection with it. */
function useForgetDeletedFolder(folderId: string | null): void {
  const deleted = useIsDeletedFolder(folderId)
  const forgetFolder = useFolderFilesPanel((panel) => panel.forgetFolder)
  useEffect(() => {
    if (folderId && deleted) forgetFolder(folderId)
  }, [folderId, deleted, forgetFolder])
}

/** True once the folders list has loaded without `folderId`; false while it loads, so nothing flickers away. */
function useIsDeletedFolder(folderId: string | null): boolean {
  const { data } = useFolders()
  if (!folderId || !data) return false
  return !data.folders.some((folder) => folder.id === folderId)
}

function useFolderName(folderId: string | null): string {
  const { data } = useFolders()
  return data?.folders.find((folder) => folder.id === folderId)?.name ?? 'Folder'
}

function fileCount(n: number): string {
  return n === 1 ? '1 file' : `${n} files`
}
