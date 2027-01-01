// The one ports object the send-turn steps take (route-modules RTMD-C-014.7): the conversation store and the turn
// registry the persist step writes to, the two boundaries a test fakes (where a model is served, and the hold that keeps
// it out while the GPU is held for media generation), and the daemon's dependencies the generation runs on.
import type { Deps } from '../../deps'
import type { ChatHold } from '../../media/chat-hold'
import type { ChatTurns } from '../chat-turns'
import { type ChatUpstream, resolveChatUpstream } from '../chat-upstream'
import type { ConversationStore } from '../db'
import { modelHold } from '../held-chat-model'
import { isTurnRefusal, type TurnRefusal } from './turn-refusal'

export interface UpstreamPort {
  /** Where `model` is generated now, or why it cannot be. */
  resolve(model: string | undefined): Promise<ChatUpstream | TurnRefusal>
}

export interface HoldPort {
  /** The hold a turn waits on when its model is out for media generation, or null when the answer stands. */
  holdFor(resolved: ChatUpstream | TurnRefusal): ChatHold | null
}

export interface TurnPorts {
  deps: Deps
  store: ConversationStore
  turns: ChatTurns
  upstream: UpstreamPort
  hold: HoldPort
}

export function turnPorts(d: Deps): TurnPorts {
  return {
    deps: d,
    store: d.db,
    turns: d.chatTurns,
    upstream: {
      resolve: async (model) => {
        const resolved = resolveChatUpstream(d, model)
        return resolved.ok ? resolved.upstream : { status: resolved.status, code: resolved.code, message: resolved.message }
      },
    },
    hold: {
      holdFor: (resolved) => (isTurnRefusal(resolved) ? modelHold(d, { ok: false, status: 409, code: resolved.code, message: resolved.message }) : null),
    },
  }
}
