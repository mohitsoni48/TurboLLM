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

  it('gives prose still streaming the same cut as the finished reply', () => {
    const finished = 'First sentence. Second sentence. Third one.'
    const streaming = 'First sentence. Second sen'
    expect(heardMarkdownChars(streaming, 'First sentence.')).toBe(16)
    expect(heardMarkdownChars(finished, 'First sentence.')).toBe(16)
  })

  it('is 0 when nothing was heard, even before a code block that is never read aloud', () => {
    expect(heardMarkdownChars('```\nnpm i\n```\nThen restart. Done.', '')).toBe(0)
  })

  it('never cuts inside a code block still streaming', () => {
    const streaming = "Here's the code:\n```python\nimport os\nprint(os.ge"
    expect(heardMarkdownChars(streaming, "Here's the code:")).toBe(before(streaming, '```'))
  })

  it('never cuts after markup still waiting for its words', () => {
    expect(heardMarkdownChars('First sentence. **', 'First sentence.')).toBe(16)
  })

  it('never cuts inside reasoning still streaming', () => {
    expect(heardMarkdownChars('Sure.\n<think>let me consider this carefully', 'Sure.')).toBe(6)
  })

  it('is the whole reply when all of it was heard and its last line has no full stop', () => {
    const reply = '- one thing.\n- item three'
    expect(heardMarkdownChars(reply, 'one thing.\nitem three')).toBe(reply.length)
  })

  it('keeps no code block after the last sentence heard, even at the end of the reply', () => {
    const reply = 'Run this:\n```\nnpm i\n```'
    expect(heardMarkdownChars(reply, 'Run this:')).toBe(before(reply, '```'))
  })

  it('keeps only what was heard: a finished reply with code after the heard sentence cuts before the code', () => {
    const finished = "Here's the code:\n```python\nimport os\nprint(os.getcwd())\n```\nThat prints the folder."
    expect(heardMarkdownChars(finished, "Here's the code:")).toBe(before(finished, '```'))
  })

  it('cuts a reply the same whether it was still streaming or had finished', () => {
    const finished = "Here's the code:\n```python\nimport os\nprint(os.getcwd())\n```\nThat prints the folder."
    const streaming = "Here's the code:\n```python\nimport os\nprint(os.ge"
    expect(heardMarkdownChars(streaming, "Here's the code:")).toBe(heardMarkdownChars(finished, "Here's the code:"))
  })

  // The text before a tool call and the text after it meet with no space between them ("that.Here"): a stretch heard up
  // to the tool call is cut there, not at the end of the next stretch's first sentence.
  it('cuts where a stretch before a tool call ends, when the next one follows with no space', () => {
    const reply = 'Let me check that.Here it is. And more.'
    expect(heardMarkdownChars(reply, 'Let me check that.')).toBe('Let me check that.'.length)
    expect(heardMarkdownChars(reply, 'Let me check that.Here it is.')).toBe(before(reply, 'And'))
  })

  it('keeps a skipped code block between two heard sentences', () => {
    const reply = 'Run this:\n```\nnpm i\n```\nThen restart it. Done.'
    expect(heardMarkdownChars(reply, 'Run this:\nThen restart it.')).toBe(before(reply, 'Done'))
  })
})
