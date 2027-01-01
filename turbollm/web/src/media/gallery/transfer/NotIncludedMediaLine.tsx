// A media description an imported text-only export carries in place of its file (MGGL-C-041.1): the item's type and
// prompt as plain text, never markup, where the result would be.
import type { NotIncludedMedia } from '../../chat/generation-types'
import { textWithoutMissing } from '../gallery-text'
import { useMgglText } from '../mggl-strings'

export function NotIncludedMediaLine({ media }: { media: NotIncludedMedia }) {
  const t = useMgglText()
  return (
    <p data-testid="chat.message.media.not_included" className="mt-2 rounded-lg border border-dashed border-border px-3 py-2 text-[13px] text-muted">
      {textWithoutMissing(t, 'mggl.import.not_included', { type: t(`mggl.type.${media.type}`), prompt: media.prompt })}
    </p>
  )
}
