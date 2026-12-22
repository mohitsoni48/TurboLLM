// The chat screen's export and import (refactor R4): Export chat's dialog, open or not, and the import of a picked file,
// kept here so ChatScreen only opens one and hands the other its file.
import { useState } from 'react'
import { type ChatImport, type ChatImportCallbacks, useChatImport } from './useChatImport'

export interface ChatTransfer {
  exportOpen: boolean
  openExport(): void
  closeExport(): void
  chatImport: ChatImport
}

export function useChatTransfer(callbacks: ChatImportCallbacks): ChatTransfer {
  const [exportOpen, setExportOpen] = useState(false)
  const chatImport = useChatImport(callbacks)
  return { exportOpen, openExport: () => setExportOpen(true), closeExport: () => setExportOpen(false), chatImport }
}
