// inspect:chef-parser-hold-from-tags and inspect:chef-parser-after-closer (RP-34, CHEF-C-031, CHEF-C-032, CHEF-C-103,
// CHEF-C-112): every read of the reply parser releases exactly what vector chef_reply_hold says. Text that cannot
// start a tag of the current phase is released by the read that receives it; after the channel closer whitespace is
// dropped, the first final marker removed and every other character shown. Fails on the base commit, whose parser
// holds 29 characters in the opening window, closer-length characters while reasoning, and drops the text after the
// channel closer.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as parser from '../parser'
import * as baseParser from './test-support/base-parser'
import { type ChefCase, chefCase } from './test-support/chef-vectors'
import { type FeedStep, feedParser, type Release, splitText } from './test-support/parser-feed'

interface HoldInput {
  chunks?: FeedStep[]
  text?: string
  split?: 'whole' | number
  tags?: unknown
  show_reads?: boolean
}

interface HoldExpect {
  reasoning: string
  content: string
  reads?: Release[][]
  end?: Release[]
}

const PARSER_SOURCE = fileURLToPath(new URL('../parser.ts', import.meta.url))
const FRAMING = ['<|start|>', '<|channel|>', '<|message|>']

function hold(id: string): ChefCase<HoldInput, HoldExpect> {
  return chefCase<HoldInput, HoldExpect>('chef_reply_hold', id)
}

function stepsOf(input: HoldInput): FeedStep[] {
  return input.chunks ?? splitText(input.text ?? '', input.split ?? 'whole')
}

/** Asserts every read and the end of case `id` release exactly the vector's, and the joined texts. */
function assertReads(id: string): void {
  const vector = hold(id)
  const fed = feedParser(parser, stepsOf(vector.input), vector.input.tags)
  const expected: Record<string, unknown> = { reasoning: vector.expect.reasoning, content: vector.expect.content }
  const actual: Record<string, unknown> = { reasoning: fed.reasoning, content: fed.content }
  if (vector.expect.reads) {
    expected.reads = vector.expect.reads
    expected.end = vector.expect.end ?? []
    actual.reads = fed.reads
    actual.end = fed.end
  }
  assert.deepEqual(actual, expected, `${id}: ${vector.note}`)
}

describe('inspect:chef-parser-hold-from-tags', () => {
  it('CHEF-C-031.1 a first chunk "Hello" is released as content by its own read (rh-010)', () => {
    assertReads('rh-010')
  })

  it('CHEF-C-031.2 a first chunk "Hi <thi" releases "Hi " and holds "<thi"; the next chunk "nk>x" gives reasoning "x" (rh-011)', () => {
    assertReads('rh-011')
  })

  it('CHEF-C-031.3 while reasoning, a chunk "abc" is released as reasoning by its own read (rh-012)', () => {
    assertReads('rh-012')
  })

  it('CHEF-C-031.3 every read of rh-001 to rh-018 releases exactly the vector reads and end', () => {
    const ids = Array.from({ length: 18 }, (_, i) => `rh-${String(i + 1).padStart(3, '0')}`)
    const failures: string[] = []
    for (const id of ids) {
      try {
        assertReads(id)
      } catch (error) {
        failures.push(error instanceof Error ? error.message.split('\n')[0] : String(error))
      }
    }
    assert.deepEqual(failures, [])
  })

  it('CHEF-C-031.3 (CHEF-C-103) the parser source writes no hold or window length from a named tag; each is computed from the tag list of its phase', () => {
    const source = readFileSync(PARSER_SOURCE, 'utf8')
    const fixedLengths = [...source.matchAll(/\b[A-Z][A-Z0-9_]{2,}\.length\b[^\n]*/g)].map((m) => m[0].trim())
    assert.deepEqual(fixedLengths, [], 'no hold length is taken from one named tag constant')
  })

  it('CHEF-C-031.3 negative control: the base parser releases nothing for "Hello" (rh-010) and "abc" (rh-012) in that read', () => {
    assert.deepEqual(feedParser(baseParser, hold('rh-010').input.chunks ?? []).reads, [[]])
    assert.deepEqual(feedParser(baseParser, hold('rh-012').input.chunks ?? []).reads, [[], []])
  })

  it('CHEF-C-031.4 with a tag list holding an extra 40-character opener, that opener split at character 35 is recognised (rh-013)', () => {
    const vector = hold('rh-013')
    const tags = vector.input.tags as { open: string }[]
    assert.equal(tags[2].open.length, 40, 'the extra opener has 40 characters')
    assert.equal(String(vector.input.chunks?.[0] ?? '').length, 35, 'split at character 35')
    assertReads('rh-013')
  })

  it('CHEF-C-031.4 the extra tag list changes nothing else: a plain reply reads the same with it', () => {
    const tags = hold('rh-013').input.tags
    for (const id of ['rh-001', 'rh-003', 'rh-010', 'rh-016']) {
      const steps = stepsOf(hold(id).input)
      assert.deepEqual(feedParser(parser, steps, tags), feedParser(parser, steps), id)
    }
  })
})

describe('inspect:chef-parser-after-closer', () => {
  it('CHEF-C-032.1 chunks "...R<|end|>" and "Hello there" give reasoning "R" and content "Hello there" (rh-019)', () => {
    assertReads('rh-019')
  })

  it('CHEF-C-032.2 a newline, then the final marker split as "<|start|>assi" and "stant...F", gives content "F", the middle read releasing nothing (rh-020)', () => {
    assertReads('rh-020')
  })

  it('CHEF-C-032.3 the same output whole, per character and in chunks of 7 gives content "F" each time (rh-021 to rh-023)', () => {
    for (const id of ['rh-021', 'rh-022', 'rh-023']) assertReads(id)
  })

  it('CHEF-C-032.4 text before the final marker in one chunk gives content "Note F" (rh-024)', () => {
    assertReads('rh-024')
  })

  it('CHEF-C-032.5 after the closer a chunk "Hello" is released as content by its own read (rh-025)', () => {
    assertReads('rh-025')
  })

  it('CHEF-C-032.6 "R<|end|>Hi <|sta" releases "Hi " in its read and "<|sta" at the end of the stream (rh-026)', () => {
    assertReads('rh-026')
  })

  it('CHEF-C-032.7 no content of rh-019 to rh-026 holds <|start|>, <|channel|> or <|message|>', () => {
    for (let n = 19; n <= 26; n++) {
      const id = `rh-0${n}`
      const content = feedParser(parser, stepsOf(hold(id).input)).content
      for (const tag of FRAMING) assert.equal(content.includes(tag), false, `${id} content ${JSON.stringify(content)} holds ${tag}`)
    }
  })

  it('CHEF-C-032 boundaries: whitespace after the closer is dropped across chunks only there; a held marker start that is not the marker is content; a later marker is content (rh-027 to rh-031)', () => {
    for (const id of ['rh-027', 'rh-028', 'rh-029', 'rh-030', 'rh-031']) assertReads(id)
  })

  it('CHEF-C-032 exempt outputs of CHEF-C-030.7: the new content of rh-035 and rh-036, with the reasoning unchanged', () => {
    for (const id of ['rh-035', 'rh-036']) assertReads(id)
  })

  it('CHEF-C-032.1 negative control: the base parser gives no content for rh-019 and rh-025, the marker tail for rh-020 and "F" for rh-024', () => {
    assert.equal(feedParser(baseParser, stepsOf(hold('rh-019').input)).content, '')
    assert.equal(feedParser(baseParser, stepsOf(hold('rh-025').input)).content, '')
    assert.equal(feedParser(baseParser, stepsOf(hold('rh-020').input)).content, 'stant<|channel|>final<|message|>F')
    assert.equal(feedParser(baseParser, stepsOf(hold('rh-024').input)).content, 'F')
  })
})
