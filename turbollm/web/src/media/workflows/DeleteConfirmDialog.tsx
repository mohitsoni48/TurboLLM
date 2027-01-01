// The delete confirmation of an imported workflow (MGWF-C-048.1): it names the workflow and the mode that falls back
// to its default; Escape or Cancel keeps it, Delete sends one DELETE.
import { useState } from 'react'
import { Button } from '../../components/ui/button'
import { workflowApi } from '../../lib/mgwf-api'
import { ModalShell } from './ModalShell'
import { useMgwfText } from './mgwf-text'

export function DeleteConfirmDialog({ workflow, mode, onClose }: { workflow: { id: string; name: string }; mode: string; onClose: () => void }) {
  const text = useMgwfText()
  const [busy, setBusy] = useState(false)
  const accept = () => {
    if (busy) return
    setBusy(true)
    workflowApi
      .remove(workflow.id)
      .then(onClose)
      .catch((error: unknown) => {
        console.warn('[mgwf] deleting a workflow failed', error)
        setBusy(false)
      })
  }
  return (
    <ModalShell testId="mgwf.delete.dialog" title={text.t('mgwf.delete')} onClose={onClose}>
      <p className="text-[13px] text-ink">{text.t('mgwf.delete.confirm', { name: workflow.name, mode: text.mode(mode) })}</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          {text.t('mgwf.confirm.decline')}
        </Button>
        <Button data-testid="mgwf.delete.accept" onClick={accept} disabled={busy}>
          {text.t('mgwf.delete')}
        </Button>
      </div>
    </ModalShell>
  )
}
