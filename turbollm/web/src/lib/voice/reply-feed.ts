// Feeds a reply being written to its reading aloud (ChatScreen, typed chats and voice conversations alike). Often
// enough to read each sentence as it completes; and when the reply stops for a tool call, all of the text so far, which
// is final for that stretch, so the model's own "let me check" is read before the tool runs (founder decision
// 2026-12-13).
import type { LiveToolCall } from '../chat-types'
import type { SpeechStream } from './tts'

/** Preparing the text is a pass over the whole reply: without a sentence end, hand it over every this many characters. */
const FEED_EVERY_CHARS = 48

const ENDS_A_SENTENCE = /[.!?…。！？\n]\s*$/

/** The reply's tool calls so far: how many, and whether the newest is still running or waiting for approval. */
export interface ToolCallsSoFar {
  count: number
  lastOneOpen: boolean
}

export class ReplyFeed {
  private fedChars = 0
  private toolCallsSettled = 0
  private lastContent = ''

  constructor(readonly assistantId: string, private readonly stream: SpeechStream) {}

  /** The reply so far, and its tool calls so far. */
  grew(content: string, toolCalls: ToolCallsSoFar): void {
    this.lastContent = content
    if (this.stretchIsOver(content, toolCalls)) {
      this.toolCallsSettled = toolCalls.count
      this.fedChars = content.length
      this.stream.settle(content)
    } else if (this.worthHandingOver(content)) {
      this.fedChars = content.length
      this.stream.update(content)
    }
  }

  /** The reply finished: read the rest of it, as saved, or as last seen when the saved copy has none. */
  end(saved: string | undefined): void {
    this.stream.end(saved || this.lastContent)
  }

  /** A new tool call ends the stretch of text before it; text arriving while the newest call is still open is final too. */
  private stretchIsOver(content: string, toolCalls: ToolCallsSoFar): boolean {
    return toolCalls.count > this.toolCallsSettled || (toolCalls.lastOneOpen && content.length !== this.fedChars)
  }

  private worthHandingOver(content: string): boolean {
    const grown = content.length - this.fedChars
    return grown >= FEED_EVERY_CHARS || grown < 0 || (grown > 0 && ENDS_A_SENTENCE.test(content))
  }
}

/** A tool call still running or waiting for approval. */
export function isOpenToolCall(call: Pick<LiveToolCall, 'status'> | undefined): boolean {
  return call?.status === 'pending' || call?.status === 'awaiting_approval'
}
