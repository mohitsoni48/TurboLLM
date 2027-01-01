// A stored reply's generation parts, in the order its timeline places them (plan section 4), and a followed reply's
// live parts as its frames report them.
import type { MessageTimelineBlock } from '../../lib/chat-types'
import type { LiveGeneration } from '../../lib/live-timeline'
import { NotIncludedMediaLine } from '../gallery/transfer/NotIncludedMediaLine'
import { GenerationCard } from './GenerationCard'
import type { GenerationPart } from './generation-types'

/** The parts in timeline order, then any the timeline does not place. */
function ordered(parts: GenerationPart[], timeline: MessageTimelineBlock[] | undefined): GenerationPart[] {
  const placed = (timeline ?? []).flatMap((block) => (block.type === 'generation' ? parts.filter((part) => part.partId === block.id) : []))
  return [...placed, ...parts.filter((part) => !placed.includes(part))]
}

/** A first part with no space above it, so a reply led by a card has the gap above a text reply (MGCH-C-093.5). */
const LEADING_CLASS = '[&>:first-child]:mt-0'

export function MessageGenerations({ parts, timeline, convId, messageId, leading = false }: {
  parts: GenerationPart[] | undefined
  timeline: MessageTimelineBlock[] | undefined
  convId: string | undefined
  messageId: string
  /** Nothing of the reply is shown above its first part. */
  leading?: boolean
}) {
  if (!parts?.length || !convId) return null
  return (
    <div className={leading ? LEADING_CLASS : undefined}>
      {ordered(parts, timeline).map((part) =>
        part.notIncluded ? (
          <NotIncludedMediaLine key={part.partId} media={part.notIncluded} />
        ) : (
          <GenerationCard key={part.partId} part={part} convId={convId} messageId={messageId} />
        ),
      )}
    </div>
  )
}

/** A live part as a stored one, for its card. */
function storedForm(live: LiveGeneration): GenerationPart {
  return {
    partId: live.partId,
    origin: live.origin,
    kind: 'owning',
    jobId: live.jobId,
    lastState: live.state,
    requested: { mode: live.mode, prompt: live.prompt },
    mediaItems: live.mediaItems,
    refusal: live.refusal,
  }
}

export function LiveGenerationCard({ part, convId, messageId }: { part: LiveGeneration; convId: string; messageId: string }) {
  return <GenerationCard part={storedForm(part)} convId={convId} messageId={messageId} />
}
