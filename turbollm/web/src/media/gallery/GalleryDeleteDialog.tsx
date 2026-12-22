// The delete confirmation (MGGL-C-008, MGGL-C-060.3): one title and body for one item or many, one parent Media delete
// per item once confirmed (a second press does nothing), and an item another client already deleted counts as deleted.
// Focus stays inside and returns to the opening control (the workflows' ModalShell).
import { useState } from 'react'
import type { GalleryItemAnswer } from '@contract/media-gallery'
import { deleteMediaItem, GalleryRefusal } from '../../lib/mggl-api'
import { ModalShell } from '../workflows/ModalShell'
import { browserLocale } from '../mgen-strings'
import { deleteConfirm } from './gallery-text'
import { useMgglText } from './mggl-strings'

/** Deletes `id`; true once it is gone, by this request or before it. */
async function deleteOne(id: string): Promise<boolean> {
  try {
    await deleteMediaItem(id)
    return true
  } catch (error) {
    if (error instanceof GalleryRefusal && (error.status === 404 || error.status === 410)) return true
    throw error
  }
}

export function GalleryDeleteDialog({ items, onClose, onDeleted }: { items: GalleryItemAnswer[]; onClose(): void; onDeleted(ids: string[]): void }) {
  const t = useMgglText()
  const [confirmed, setConfirmed] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const text = deleteConfirm(t, items, browserLocale())
  const confirm = async () => {
    setConfirmed(true)
    const results = await Promise.allSettled(items.map((item) => deleteOne(item.id)))
    const deleted = items.filter((_, index) => results[index].status === 'fulfilled').map((item) => item.id)
    const refused = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (deleted.length > 0) onDeleted(deleted)
    if (!refused) return
    setFailure(refused.reason instanceof Error ? refused.reason.message : String(refused.reason))
    setConfirmed(false)
  }
  const button = 'rounded-md px-3 py-1.5 text-[13px] font-medium disabled:opacity-50'
  return (
    <ModalShell testId="mggl.delete.dialog" title={text.title} titleTestId="mggl.delete.title" onClose={onClose}>
      <p data-testid="mggl.delete.body" className="text-[13px] text-ink">{text.body}</p>
      {failure !== null && <p role="alert" className="mt-2 text-[13px] text-[color:var(--err)]">{failure}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" data-testid="mggl.delete.cancel" onClick={onClose} className={`${button} border border-border text-ink hover:bg-panel-2`}>
          {t('mggl.delete.cancel')}
        </button>
        <button type="button" data-testid="mggl.delete.confirm" disabled={confirmed} onClick={() => void confirm()} className={`${button} bg-[color:var(--err)] text-white`}>
          {t('mggl.delete.confirm')}
        </button>
      </div>
    </ModalShell>
  )
}
