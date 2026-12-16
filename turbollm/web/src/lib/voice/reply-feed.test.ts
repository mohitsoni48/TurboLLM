import { describe, expect, it } from 'vitest'
import { ReplyFeed, isOpenToolCall } from './reply-feed'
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

const NO_TOOLS = { count: 0, lastOneOpen: false }
const ONE_RUNNING = { count: 1, lastOneOpen: true }
const ONE_DONE = { count: 1, lastOneOpen: false }

describe('ReplyFeed', () => {
  it('hands the reply over at each sentence end, not on every token', () => {
    const { stream, handed } = recordingStream()
    const feed = new ReplyFeed('a1', stream)
    feed.grew('Hello', NO_TOOLS)
    feed.grew('Hello there.', NO_TOOLS)
    expect(handed).toEqual([['update', 'Hello there.']])
  })

  it('hands it over every few dozen characters without a sentence end', () => {
    const { stream, handed } = recordingStream()
    const feed = new ReplyFeed('a1', stream)
    const long = 'word '.repeat(10)
    feed.grew(long, NO_TOOLS)
    expect(handed).toEqual([['update', long]])
  })

  // The reply stopping for a tool call: what it wrote is final for now, read before the tool runs.
  it('settles the text so far when a tool call of the reply arrives, whatever it ends in', () => {
    const { stream, handed } = recordingStream()
    const feed = new ReplyFeed('a1', stream)
    feed.grew('Let me look that up', NO_TOOLS)
    feed.grew('Let me look that up', ONE_RUNNING)
    expect(handed).toEqual([['settle', 'Let me look that up']])
  })

  it('settles once per tool call, and goes on feeding the text that follows it', () => {
    const { stream, handed } = recordingStream()
    const feed = new ReplyFeed('a1', stream)
    feed.grew('Let me check that.', ONE_RUNNING)
    feed.grew('Let me check that.', ONE_DONE)
    feed.grew('Let me check that.Here it is.', ONE_DONE)
    expect(handed).toEqual([['settle', 'Let me check that.'], ['update', 'Let me check that.Here it is.']])
  })

  // Review B-1: the daemon sends the line before the call first, but a line that arrives after the call was announced,
  // while it is still running or waiting for approval, is just as final: it is read before the tool is done.
  it('settles text that arrives while the newest tool call is still open', () => {
    const { stream, handed } = recordingStream()
    const feed = new ReplyFeed('a1', stream)
    feed.grew('', ONE_RUNNING)
    feed.grew('Let me check that.', ONE_RUNNING)
    expect(handed).toEqual([['settle', ''], ['settle', 'Let me check that.']])
  })

  it('ends with the reply as saved, or the last text seen', () => {
    const { stream, handed } = recordingStream()
    const feed = new ReplyFeed('a1', stream)
    feed.grew('Partial', NO_TOOLS)
    feed.end(undefined)
    feed.end('Saved reply.')
    expect(handed).toEqual([['end', 'Partial'], ['end', 'Saved reply.']])
  })
})

describe('isOpenToolCall', () => {
  it('is a call still running or waiting for approval', () => {
    expect(['pending', 'awaiting_approval', 'done', 'error'].map((status) => isOpenToolCall({ status } as never))).toEqual([true, true, false, false])
    expect(isOpenToolCall(undefined)).toBe(false)
  })
})
