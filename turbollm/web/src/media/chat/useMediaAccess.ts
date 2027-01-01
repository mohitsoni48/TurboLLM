// What the chat needs to know of the parent's media generation status: whether this credential may use media
// generation at all (a refused status read, MGEN-C-070; SF-24), whether the queue has the chat model swapped out
// (SF-22), and the backend's availability for the panel (MGCH-C-041).
import { isPermissionDenied } from '../../lib/mgch-api'
import { useMediaGenerationStatus } from '../../lib/mgen-queries'

export interface MediaAccess {
  /** The credential lacks `media:generate`: results show the not-allowed marker and no action or panel is offered. */
  denied: boolean
  /** Media generation answered this credential (its status, or its refusal): a forced send gets a real answer. */
  answered: boolean
  /** The queue holds the GPU with the chat model swapped out: a chat message is sent and waits (SB-4). */
  swappedOut: boolean
  availability: string | undefined
  /** The media host's name, on a forwarding device. */
  machine: string | undefined
}

export function useMediaAccess(): MediaAccess {
  const status = useMediaGenerationStatus()
  const data = status.data
  return {
    denied: isPermissionDenied(status.error),
    answered: !!data || isPermissionDenied(status.error),
    swappedOut: !!data && data.hold_reason !== null && !!data.model,
    availability: data?.availability,
    machine: data?.link?.machine,
  }
}
