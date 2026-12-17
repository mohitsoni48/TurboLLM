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

  // Review B-2: besides sentence and line ends, the only cut points are where the reply really stopped for a tool call
  // (the reading's stretch ends). A dotted name, an abbreviation or a decimal is never cut.
  it.each([
    ['In Go, print with `fmt.Println`. It takes any values. Then build it.', 'In Go, print with fmt.Println.', 'It takes'],
    ['To print, call `Console.WriteLine`. Then run it.', 'To print, call Console.WriteLine.', 'Then'],
    ['Use `Object.Keys`. Then more.', 'Use Object.Keys.', 'Then'],
    ['Ask Mr.Smith. Next one.', 'Ask Mr.Smith.', 'Next'],
    ['Visit the U.S.A. Next one.', 'Visit the U.S.A.', 'Next'],
    ['It costs 3.50 now. Next one.', 'It costs 3.50 now.', 'Next'],
    ['See example.com/Docs today. Next one.', 'See example.com/Docs today.', 'Next'],
  ])('never cuts inside %j', (reply, heard, next) => {
    expect(heardMarkdownChars(reply, heard)).toBe(before(reply, next))
  })

  // Review B-2, S-3: the text before a tool call and the text after it can meet with no space between them. Where only
  // the text before the call was heard, the cut is where the reply stopped, whatever that text ended in.
  it.each([
    ['Let me check that.Here it is. And more.', 'Let me check that.', 18],
    ['Let me check the weather:The weather is sunny. Bye now.', 'Let me check the weather:', 25],
    ['Let me look that upThe weather is sunny. Bye now.', 'Let me look that up', 19],
    ['Let me check.**Weather** is sunny. Bye now.', 'Let me check.', 13],
  ])('cuts %j where the reply stopped for a tool call', (reply, heard, stretchEnd) => {
    expect(heardMarkdownChars(reply, heard, [stretchEnd])).toBe(stretchEnd)
  })

  it('cuts past a stretch end at the end of the next sentence heard', () => {
    const reply = 'Let me check that.Here it is. And more.'
    expect(heardMarkdownChars(reply, 'Let me check that.Here it is.', [18])).toBe(before(reply, 'And'))
  })

  it('keeps a skipped code block between two heard sentences', () => {
    const reply = 'Run this:\n```\nnpm i\n```\nThen restart it. Done.'
    expect(heardMarkdownChars(reply, 'Run this:\nThen restart it.')).toBe(before(reply, 'Done'))
  })
})
