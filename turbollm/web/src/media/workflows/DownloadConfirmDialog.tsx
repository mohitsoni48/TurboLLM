// The download confirmation of a mode's default models (MGWF-C-020, MGWF-C-021.3, MGWF-C-022.1): every missing file with
// size and folder, the total and the free space, the destination, each source host and licence, all from the daemon's
// offer. Download sends one keyed accept (a second activation does nothing); a disk refusal shows in the dialog.
import type { WorkflowMode } from '@contract/media-workflows'
import { useEffect, useRef, useState } from 'react'
import { Button } from '../../components/ui/button'
import { type DownloadOffer, WorkflowCallError, workflowApi } from '../../lib/mgwf-api'
import { ModalShell } from './ModalShell'
import { type MgwfText, useMgwfText } from './mgwf-text'

export function DownloadConfirmDialog({ mode, onClose }: { mode: WorkflowMode; onClose: () => void }) {
  const text = useMgwfText()
  const [offer, setOffer] = useState<DownloadOffer | null>(null)
  const [error, setError] = useState<string | null>(null)
  const accepting = useRef(false)

  useEffect(() => {
    const live = { current: true }
    workflowApi
      .downloadOffer(mode)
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
    if (!offer || accepting.current) return
    accepting.current = true
    workflowApi
      .acceptDownload(mode, offer.key)
      .then(onClose)
      .catch((failure: unknown) => setError(failureText(text, failure)))
  }

  return (
    <ModalShell testId="mgwf.confirm.dialog" title={text.t('mgwf.confirm.title', { mode: text.mode(mode) })} onClose={onClose}>
      {offer && <OfferLines offer={offer} text={text} />}
      {error && (
        <p data-testid="mgwf.confirm.error" role="alert" className="mt-3 text-[12px] text-[var(--err)]">
          {error}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button data-testid="mgwf.confirm.decline" variant="outline" onClick={onClose}>
          {text.t('mgwf.confirm.decline')}
        </Button>
        <Button data-testid="mgwf.confirm.accept" onClick={accept} disabled={!offer || error !== null}>
          {text.t('mgwf.confirm.accept')}
        </Button>
      </div>
    </ModalShell>
  )
}

function OfferLines({ offer, text }: { offer: DownloadOffer; text: MgwfText }) {
  const hosts = [...new Set(offer.files.map((file) => hostOf(file.source)))]
  const licences = [...new Set(offer.files.map((file) => file.licence))]
  return (
    <div className="flex flex-col gap-1.5 text-[13px] text-ink">
      <ul className="flex flex-col gap-1">
        {offer.files.map((file) => (
          <li key={file.name} data-testid="mgwf.confirm.file">
            {text.t('mgwf.confirm.file', { name: file.name, size: text.size(file.bytes), folder: file.folderKind })}
          </li>
        ))}
      </ul>
      <p data-testid="mgwf.confirm.total">{text.t('mgwf.confirm.total', { size: text.size(offer.total), free: text.size(offer.free ?? 0) })}</p>
      <p data-testid="mgwf.confirm.destination">{text.t('mgwf.confirm.destination', { path: offer.destination })}</p>
      {hosts.map((host) => (
        <p key={host} data-testid="mgwf.confirm.source">
          {text.t('mgwf.confirm.source', { host })}
        </p>
      ))}
      {licences.map((licence) => (
        <p key={licence} data-testid="mgwf.confirm.licence">
          {text.t('mgwf.confirm.licence', { licence })}
        </p>
      ))}
    </div>
  )
}

function hostOf(source: string): string {
  try {
    return new URL(source).host
  } catch (error) {
    if (error instanceof TypeError) return source
    throw error
  }
}

/** A refused call as its `mgwf.` text, or the error code when the daemon gave no workflow key. */
export function failureText(text: MgwfText, failure: unknown): string {
  if (failure instanceof WorkflowCallError && failure.body.code) return text.problem({ code: failure.body.code, params: failure.body.params })
  return failure instanceof Error ? failure.message : String(failure)
}
