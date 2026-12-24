// The hidden file input every chat import opens (F-024, MGGL-W-005.3; refactor R26-R2): one accept list for Chat and
// Media, the picked file handed on and the input cleared, so the same file can be picked again.
import { forwardRef } from 'react'

/** A TurboLLM chat file, an OpenAI JSON export, or a with-media archive. */
const ACCEPTED = '.turbollm-chat.json,.json,.turbollm-chat.zip'

export const ChatImportInput = forwardRef<HTMLInputElement, { onFile(file: File): void }>(function ChatImportInput({ onFile }, ref) {
  return (
    <input
      ref={ref}
      type="file"
      accept={ACCEPTED}
      hidden
      data-testid="chat.import.input"
      onChange={(event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) onFile(file)
      }}
    />
  )
})
