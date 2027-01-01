// What the chat screen shows for an export or an import: the Export chat dialog of the open chat, and the import's
// progress, result line and refusal dialog.
import { ChatImportFeedback } from './ChatImportFeedback'
import { ExportDialog } from './ExportDialog'
import type { ChatTransfer } from './useChatTransfer'

export function ChatTransferViews({ transfer, convId }: { transfer: ChatTransfer; convId: string | null }) {
  return (
    <>
      <ChatImportFeedback chatImport={transfer.chatImport} />
      {transfer.exportOpen && convId && <ExportDialog convId={convId} onClose={transfer.closeExport} />}
    </>
  )
}
