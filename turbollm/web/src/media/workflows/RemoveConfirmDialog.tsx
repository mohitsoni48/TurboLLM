// The removal confirmation of a mode's downloaded default models (MGWF-C-031): each file TurboLLM downloaded with size
// and folder, the files another mode also uses, the total and the note that files put in by hand stay. Remove sends one
// POST; the freed size the daemon reports is passed back for the row and the announcement.
import type { WorkflowMode } from '@contract/media-workflows'
import { useEffect, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { type RemovalOffer, workflowApi } from '../../lib/mgwf-api'
import { failureText } from './DownloadConfirmDialog'
import { ModalShell } from './ModalShell'
import { useMgwfText } from './mgwf-text'

export function RemoveConfirmDialog({ mode, onClose, onRemoved }: { mode: WorkflowMode; onClose: () => void; onRemoved: (freed: number) => void }) {
  const text = useMgwfText()
  const [offer, setOffer] = useState<RemovalOffer | null>(null)
  const [error, setError] = useState<string | null>(null)
  const removing = useRef(false)

  useEffect(() => {
    const live = { current: true }
    workflowApi
      .removalOffer(mode)
      .then((answer) => {
        if (live.current) setOffer(answer)
      })
      .catch((failure: unknown) => {
        if (live.current) setError(failureText(text, failure))
      })
    return () => {
      live.current = false
    }
  }, [mode, text])

  const accept = () => {
    if (!offer || removing.current) return
    removing.current = true
    workflowApi
      .acceptRemoval(mode)
      .then((answer) => {
        onRemoved(answer.freed)
        onClose()
      })
      .catch((failure: unknown) => {
        removing.current = false
        setError(failureText(text, failure))
      })
  }

  return (
    <ModalShell testId="mgwf.remove.dialog" title={text.t('mgwf.remove.title', { mode: text.mode(mode) })} onClose={onClose}>
      {offer && (
        <div className="flex flex-col gap-1.5 text-[13px] text-ink">
          <ul className="flex flex-col gap-1">
            {offer.files.map((file) => (
              <li key={file.path} data-testid="mgwf.remove.file">
                {text.t('mgwf.confirm.file', { name: file.name, size: text.size(file.bytes), folder: file.folderKind })}
                {file.sharedWith.length > 0 && (
                  <span data-testid="mgwf.remove.shared" className="block text-[12px] text-muted">
                    {text.t('mgwf.remove.shared', { modes: file.sharedWith.map(text.mode).join(', ') })}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <p data-testid="mgwf.remove.total">{text.t('mgwf.remove.total', { size: text.size(offer.total) })}</p>
          <p data-testid="mgwf.remove.kept_note" className="text-muted">
            {text.t('mgwf.remove.kept_note')}
          </p>
        </div>
      )}
      {error && (
        <p data-testid="mgwf.remove.busy" role="alert" className="mt-3 text-[12px] text-[var(--err)]">
          {error}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button data-testid="mgwf.remove.decline" variant="outline" onClick={onClose}>
          {text.t('mgwf.remove.decline')}
        </Button>
        <Button data-testid="mgwf.remove.accept" onClick={accept} disabled={!offer}>
          {text.t('mgwf.remove.accept')}
        </Button>
      </div>
    </ModalShell>
  )
}
