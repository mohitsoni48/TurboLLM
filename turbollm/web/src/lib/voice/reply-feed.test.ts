import { describe, expect, it } from 'vitest'
import { ReplyFeed } from './reply-feed'
import type { SpeechStream } from './tts'

/** A stream that records what it was handed. */
function recordingStream() {
  const handed: Array<[keyof SpeechStream, string]> = []
  const stream: SpeechStream = {
    update: (text) => { handed.push(['update', text]) },
    settle: (text) => { handed.push(['settle', text]) },
    end: (text) => { handed.push(['end', text]) },
  }
  return { stream, handed }
}

describe('ReplyFeed', () => {
  it('hands the reply over at each sentence end, not on every token', () => {
    const { stream, handed } = recordingStream()
    const feed = new ReplyFeed('a1', stream)
    feed.grew('Hello', 0)
    feed.grew('Hello there.', 0)
    expect(handed).toEqual([['update', 'Hello there.']])
  })

  it('hands it over every few dozen characters without a sentence end', () => {
    const { stream, handed } = recordingStream()
    const feed = new ReplyFeed('a1', stream)
    const long = 'word '.repeat(10)
    feed.grew(long, 0)
    expect(handed).toEqual([['update', long]])
  })

  // The reply stopping for a tool call: what it wrote is final for now, read before the tool runs.
  it('settles the text so far when a tool call of the reply arrives, whatever it ends in', () => {
    const { stream, handed } = recordingStream()
    const feed = new ReplyFeed('a1', stream)
    feed.grew('Let me look that up', 0)
    feed.grew('Let me look that up', 1)
    expect(handed).toEqual([['settle', 'Let me look that up']])
  })

  it('settles once per tool call, and goes on feeding the text that follows it', () => {
    const { stream, handed } = recordingStream()
    const feed = new ReplyFeed('a1', stream)
    feed.grew('Let me check that.', 1)
    feed.grew('Let me check that.', 1)
    feed.grew('Let me check that.Here it is.', 1)
    expect(handed).toEqual([['settle', 'Let me check that.'], ['update', 'Let me check that.Here it is.']])
  })

  it('ends with the reply as saved, or the last text seen', () => {
    const { stream, handed } = recordingStream()
    const feed = new ReplyFeed('a1', stream)
    feed.grew('Partial', 0)
    feed.end(undefined)
    feed.end('Saved reply.')
    expect(handed).toEqual([['end', 'Partial'], ['end', 'Saved reply.']])
  })
})
