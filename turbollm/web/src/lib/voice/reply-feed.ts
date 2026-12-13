// Feeds a reply being written to its reading aloud (ChatScreen, typed chats and voice conversations alike). Often
// enough to read each sentence as it completes; and when the reply stops for a tool call, all of the text so far, which
// is final for that stretch, so the model's own "let me check" is read before the tool runs (founder decision
// 2026-12-13).
import type { SpeechStream } from './tts'

/** Preparing the text is a pass over the whole reply: without a sentence end, hand it over every this many characters. */
const FEED_EVERY_CHARS = 48

const ENDS_A_SENTENCE = /[.!?…。！？\n]\s*$/

export class ReplyFeed {
  private fedChars = 0
  private toolCallsSettled = 0
  private lastContent = ''

  constructor(readonly assistantId: string, private readonly stream: SpeechStream) {}

  /** The reply so far, and how many tool calls it has made. */
  grew(content: string, toolCalls: number): void {
    this.lastContent = content
    if (toolCalls > this.toolCallsSettled) {
      this.toolCallsSettled = toolCalls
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

  private worthHandingOver(content: string): boolean {
    const grown = content.length - this.fedChars
    return grown >= FEED_EVERY_CHARS || grown < 0 || (grown > 0 && ENDS_A_SENTENCE.test(content))
  }
}
