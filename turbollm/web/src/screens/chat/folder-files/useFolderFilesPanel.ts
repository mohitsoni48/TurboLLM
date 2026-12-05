// Which folder's Files panel is open, which file it previews and how wide it is (GitHub #341). A store rather than
// ChatScreen state, so the chat header chip, the sidebar's folder menu and a read_folder_file tool card can each open
// it without prop-drilling. File data itself lives in react-query (useFolderFiles); only the width is persisted.
import { create } from 'zustand'

export const PANEL_WIDTH_KEY = 'tllm-folder-files-panel-w'
export const PANEL_MIN_W = 280
export const PANEL_DEFAULT_W = 420
const PANEL_MAX_SHARE_OF_WINDOW = 0.6

interface FolderFilesPanelState {
  open: boolean
  folderId: string | null
  selectedFileId: string | null
  width: number
  openFolder: (folderId: string) => void
  openFile: (folderId: string, fileId: string) => void
  select: (fileId: string | null) => void
  close: () => void
  /** Closes the panel and drops its selection when it is showing `folderId`, a folder that no longer exists. */
  forgetFolder: (folderId: string) => void
  toggle: (folderId: string) => void
  setWidth: (px: number) => void
}

export const useFolderFilesPanel = create<FolderFilesPanelState>((set, get) => ({
  open: false,
  folderId: null,
  selectedFileId: null,
  width: clampPanelWidth(readSavedPanelWidth()),
  openFolder: (folderId) => set({
    open: true,
    folderId,
    selectedFileId: get().folderId === folderId ? get().selectedFileId : null,
  }),
  openFile: (folderId, fileId) => set({ open: true, folderId, selectedFileId: fileId }),
  select: (fileId) => set({ selectedFileId: fileId }),
  close: () => set({ open: false }),
  forgetFolder: (folderId) => {
    if (get().folderId === folderId) set({ open: false, folderId: null, selectedFileId: null })
  },
  toggle: (folderId) => {
    if (get().open && get().folderId === folderId) get().close()
    else get().openFolder(folderId)
  },
  setWidth: (px) => {
    const width = clampPanelWidth(px)
    set({ width })
    saveWidth(width)
  },
}))

export function readSavedPanelWidth(): number {
  try {
    const saved = parseInt(localStorage.getItem(PANEL_WIDTH_KEY) ?? '', 10)
    return Number.isFinite(saved) ? saved : PANEL_DEFAULT_W
  } catch {
    return PANEL_DEFAULT_W
  }
}

/** Largest the panel may grow: 60% of the window, never below the minimum. */
export function panelMaxW(): number {
  return Math.max(PANEL_MIN_W, Math.round(window.innerWidth * PANEL_MAX_SHARE_OF_WINDOW))
}

export function clampPanelWidth(px: number): number {
  return Math.round(Math.min(Math.max(px, PANEL_MIN_W), panelMaxW()))
}

function saveWidth(width: number): void {
  try {
    localStorage.setItem(PANEL_WIDTH_KEY, String(width))
  } catch {
    /* quota or disabled storage: the width still applies for this session */
  }
}
