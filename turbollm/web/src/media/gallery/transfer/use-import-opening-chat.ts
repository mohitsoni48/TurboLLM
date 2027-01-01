// Import from a Workspace screen other than Chat (owner decision MGGL-R26-SF-1): the same upload, progress, refusal
// dialog and result as Chat's import (useChatImport), and the imported chat opened when done, carrying the result
// line and a missing model to it (imported-chat-handoff.ts).
import { useQueryClient } from '@tanstack/react-query'
import { useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useModels } from '../../../lib/queries'
import { importedChatState } from './imported-chat-handoff'
import { type ChatImport, useChatImport } from './useChatImport'

export function useImportOpeningChat(): ChatImport {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const models = useModels().data
  const missingModel = useRef<string | null>(null)
  return useChatImport({
    onImported(id, notice) {
      void qc.invalidateQueries({ queryKey: ['conversations'] })
      void navigate(`/workspace/chat/${id}`, { state: importedChatState({ notice, missingModel: missingModel.current }) })
    },
    hasModel: (model) => (models?.models ?? []).some((entry) => entry.key === model),
    onModelMissing(model) {
      missingModel.current = model
    },
  })
}
