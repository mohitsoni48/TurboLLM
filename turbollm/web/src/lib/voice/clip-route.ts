// Where a finished voice recording goes: to the model as audio, through speech-to-text, to the "audio or text?"
// choice, or nowhere until something is set up. Shared by dictation (useVoiceInput) and the hands-free loop.
import type { AudioMode } from '../../stores/voice'

export type ClipRoute = 'audio' | 'text' | 'ask' | 'setup'

export interface ClipRouteContext {
  /** The chat's model takes audio input. */
  modelHears: boolean
  /** The chat's model answers aloud (this machine's own). */
  modelSpeaks: boolean
  /** Speech-to-text is set up on the daemon. */
  sttAvailable: boolean
  /** Hands-free voice mode is on: nobody is there to answer a question. */
  handsFree: boolean
  /** The saved choice between audio and text. */
  audioMode: AudioMode
}

export function routeClip(ctx: ClipRouteContext): ClipRoute {
  if (ctx.modelHears && ctx.modelSpeaks && ctx.handsFree) return 'audio' // spoken both ways (ADR-485 D2)
  if (ctx.modelHears && ctx.sttAvailable) return ctx.audioMode === 'ask' && ctx.handsFree ? 'text' : ctx.audioMode
  if (ctx.modelHears) return 'audio'
  if (ctx.sttAvailable) return 'text'
  return 'setup'
}
