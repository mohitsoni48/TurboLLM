// Whether Fork from here may copy a reply (MGCH-C-082.5, .6, .8, MGCH-C-111): refused only while the chat model is
// streaming text into it; a forced reply whose job runs and a tool reply parked on its jobs may be forked, and the
// fork's copy is never resumed by the model.

export interface ForkedReply {
  origin: 'forced' | 'tool' | 'text'
  isStreamingText: boolean
  jobState: string | null
}

export interface ForkVerdict {
  allowed: boolean
  refusal: 'generation_in_flight' | null
  modelContinuesInFork: false
}

export function forkGate(reply: ForkedReply): ForkVerdict {
  if (reply.isStreamingText) return { allowed: false, refusal: 'generation_in_flight', modelContinuesInFork: false }
  return { allowed: true, refusal: null, modelContinuesInFork: false }
}
