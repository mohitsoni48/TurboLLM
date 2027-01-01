// A forced generation send (MGCH-C-010, MGCH-C-016, MGCH-C-023): made once under a fresh request key, resolved as soon
// as the daemon accepts or refuses it, then followed in the background until its part is stored, without holding the
// composer or the chat (SF-21). A refusal keeps nothing and carries the daemon's reason and field errors.
import { requestKey } from '../../lib/request-key'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { ChatFrame } from '../../lib/chat-types'
import { type ForcedSendBody, GenerationRefusal, sendForcedMessage } from '../../lib/mgch-api'

export type ForcedOutcome = { accepted: true } | { accepted: false; refusal: GenerationRefusal | null; message: string }

/** A forced send of `body`, made under a fresh request key. */
export type ForcedSend = (body: Omit<ForcedSendBody, 'requestKey'>) => Promise<ForcedOutcome>

/** The frames after which the chat's stored reply has something new. */
const STORED_FRAMES = new Set(['meta', 'part_added', 'part_done', 'done'])

export function useForcedSend() {
  const qc = useQueryClient()
  const [pending, setPending] = useState(false)
  // The forced turns this page follows until their parts are stored; let go when the screen goes.
  const following = useRef(new Set<AbortController>())
  useEffect(() => {
    const turns = following.current
    return () => {
      for (const turn of turns) turn.abort()
      turns.clear()
    }
  }, [])

  const follow = async (convId: string, frames: AsyncIterable<ChatFrame>, turn: AbortController) => {
    const reread = () => qc.invalidateQueries({ queryKey: ['conversation', convId] })
    try {
      for await (const frame of frames) {
        if (STORED_FRAMES.has(frame.event)) void reread()
      }
    } catch (error) {
      if (!turn.signal.aborted) console.warn('[mgch] the forced turn stream ended early; the chat read has its parts', error)
    } finally {
      following.current.delete(turn)
      void reread()
      void qc.invalidateQueries({ queryKey: ['conversations'] })
    }
  }

  /** Sends a forced message to chat `convId`; resolves once the daemon accepted or refused it. */
  const sendForced = async (convId: string, body: Omit<ForcedSendBody, 'requestKey'>): Promise<ForcedOutcome> => {
    const turn = new AbortController()
    setPending(true)
    try {
      const frames = await sendForcedMessage(convId, { ...body, requestKey: requestKey() }, turn.signal)
      following.current.add(turn)
      void follow(convId, frames, turn)
      return { accepted: true }
    } catch (error) {
      const refusal = error instanceof GenerationRefusal ? error : null
      return { accepted: false, refusal, message: refusal?.reason ?? (error instanceof Error ? error.message : String(error)) }
    } finally {
      setPending(false)
    }
  }

  return { sendForced, pending }
}
