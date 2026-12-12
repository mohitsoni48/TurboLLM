import { describe, expect, it } from 'vitest'
import { heardMarkdownChars } from './heard-text'

/** Where `marker` starts in `markdown`: the cut that keeps everything before it. */
const before = (markdown: string, marker: string) => markdown.indexOf(marker)

describe('heardMarkdownChars', () => {
  it('is 0 when nothing was heard', () => {
    expect(heardMarkdownChars('First sentence. Second sentence.', '')).toBe(0)
  })

  it('is the whole reply when all of it was heard', () => {
    const reply = 'First sentence. Second sentence.'
    expect(heardMarkdownChars(reply, 'First sentence. Second sentence.')).toBe(reply.length)
  })

  it('snaps to the end of the last sentence heard', () => {
    const reply = 'First sentence. Second sentence. Third one.'
    expect(heardMarkdownChars(reply, 'First sentence.')).toBe(before(reply, 'Second'))
  })

  it('counts a heading as the words it was read as', () => {
    const reply = '# The plan\nFirst step is easy. Second step is hard.'
    expect(heardMarkdownChars(reply, 'The plan\nFirst step is easy.')).toBe(before(reply, 'Second'))
  })

  it('cuts a list at the end of the last item heard', () => {
    const reply = '- one thing.\n- two things.\n- three things.'
    expect(heardMarkdownChars(reply, 'one thing.\ntwo things.')).toBe(before(reply, '- three'))
  })

  it('keeps a code block that was skipped while reading the prose around it', () => {
    const reply = 'Run this:\n```\nnpm install\n```\nThen restart it. Done.'
    expect(heardMarkdownChars(reply, 'Run this:\nThen restart it.')).toBe(before(reply, 'Done'))
  })

  it('counts a link as its words, not its address', () => {
    const reply = 'See [the docs](https://example.com/guide.html) for more. Then try again.'
    expect(heardMarkdownChars(reply, 'See the docs for more.')).toBe(before(reply, 'Then'))
  })

  it('gives a reply still streaming the same cut as the finished reply', () => {
    const finished = 'First sentence. Second sentence. Third one.'
    const streaming = 'First sentence. Second sen'
    expect(heardMarkdownChars(streaming, 'First sentence.')).toBe(heardMarkdownChars(finished, 'First sentence.'))
  })
})
