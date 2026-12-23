// What the run view and the approval request share: untrusted text and saved page pictures.
import { useEffect, useState } from 'react'
import { HiddenCharsWarning } from '../../components/HiddenCharsWarning'
import { getPicture } from '../../lib/computer-api'
import { revealHidden } from '../../lib/hidden-chars'

/** Text from a page or a model, as plain text. A hidden character is replaced by its marker: it is never drawn. */
export function Shown({ text }: { text: string }) {
  // Each marker is keyed by its place among them.
  let marker = 0
  return (
    <>
      {revealHidden(text).pieces.map((piece) => 'text' in piece ? piece.text : (
        <span key={marker++} role="img" aria-label={`hidden character: ${piece.name}, ${piece.code}`} title={piece.name}
          className="mx-px rounded-sm border border-[color:var(--warn)] px-0.5 text-[0.85em] text-[color:var(--warn)]">
          ⟨{piece.code}⟩
        </span>
      ))}
    </>
  )
}

export function HiddenWarning({ values }: { values: (string | undefined)[] }) {
  const count = values.reduce((sum, value) => sum + (value ? revealHidden(value).hidden : 0), 0)
  return count > 0 ? <HiddenCharsWarning count={count} /> : null
}

/** A saved picture, fetched with the API key: an <img src> cannot send it. */
export function Picture({ runId, name, alt, testId }: { runId: string; name: string; alt: string; testId: string }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let made: string | undefined
    let gone = false
    getPicture(runId, name).then((blob) => {
      if (!gone) setUrl((made = URL.createObjectURL(blob)))
    }).catch(() => { if (!gone) setUrl(undefined) })
    return () => {
      gone = true
      if (made) URL.revokeObjectURL(made)
    }
  }, [runId, name])
  return <img data-testid={testId} src={url} alt={alt} className="mt-2 max-h-72 max-w-full rounded-md border border-border" />
}
