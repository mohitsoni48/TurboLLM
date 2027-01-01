// characterisation (RP-34 and the CHEF-PLAN-SB-1 fix, CHEF-C-030): what the reply parser recognises today, for any
// split of an output. Every test here passes on the base commit and must keep passing after the parser computes its
// holds from the tag list (CHEF-C-103) and keeps the text after the channel closer (CHEF-C-112).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as parser from '../parser'
import * as baseParser from './test-support/base-parser'
import { chefCase, chefCases } from './test-support/chef-vectors'
import { type FeedStep, feedParser, splitText } from './test-support/parser-feed'
import { contentMustEqualBase, parserFixtureOutputs } from './test-support/parser-fixtures'

interface HoldInput {
  chunks?: FeedStep[]
  text?: string
  split?: 'whole' | number
}

interface HoldExpect {
  reasoning: string
  content: string
  base?: { reasoning: string; content: string }
  content_must_equal?: boolean
}

function stepsOf(input: HoldInput): FeedStep[] {
  return input.chunks ?? splitText(input.text ?? '', input.split ?? 'whole')
}

/** Asserts the joined reasoning and content of vector case `id` (not its per-read releases). */
function assertJoined(id: string): void {
  const vector = chefCase<HoldInput, HoldExpect>('chef_reply_hold', id)
  const fed = feedParser(parser, stepsOf(vector.input))
  assert.deepEqual({ reasoning: fed.reasoning, content: fed.content }, { reasoning: vector.expect.reasoning, content: vector.expect.content }, `${id}: ${vector.note}`)
}

const SPLITS: readonly ('whole' | number)[] = ['whole', 1, 7]

describe('inspect:chef-parser-hold-from-tags (characterisation)', () => {
  it('CHEF-C-030.1 characterisation: <think>a</think>b one character per chunk gives reasoning "a" and content "b" (rh-001)', () => {
    assertJoined('rh-001')
  })

  it('CHEF-C-030.2 characterisation: the channel opener, closer and final marker one character per chunk give reasoning "R" and content "F" (rh-002)', () => {
    assertJoined('rh-002')
  })

  it('CHEF-C-030.3 characterisation: "Hi <think>a</think>b" in one chunk gives content "Hi ", reasoning "a" and content "b" (rh-003)', () => {
    const vector = chefCase<HoldInput, HoldExpect>('chef_reply_hold', 'rh-003')
    const fed = feedParser(parser, stepsOf(vector.input))
    assert.deepEqual(fed.reads, [[['content', 'Hi '], ['reasoning', 'a'], ['content', 'b']]])
  })

  it('CHEF-C-030.4 characterisation: a <think> after the opening window has closed is content; one at character 29 still opens (rh-004 to rh-007)', () => {
    for (const id of ['rh-004', 'rh-005', 'rh-006', 'rh-007']) assertJoined(id)
  })

  it('CHEF-C-030.5 characterisation: the end of the stream releases a held opener start as content and a held closer start as reasoning (rh-008, rh-009)', () => {
    assertJoined('rh-008')
    assertJoined('rh-009')
  })

  it('CHEF-C-030 characterisation: two openers in one chunk use the earlier one; a held channel opener start is recognised (rh-016, rh-018)', () => {
    assertJoined('rh-016')
    assertJoined('rh-018')
  })
})

describe('inspect:chef-parser-fixture-equivalence', () => {
  it('CHEF-C-030.7 for every fixture output split whole, per character and in chunks of 7, the joined reasoning equals the base parser, and so does the content where it must', () => {
    const differences: string[] = []
    for (const output of parserFixtureOutputs()) {
      for (const split of SPLITS) {
        const steps = splitText(output, split)
        const now = feedParser(parser, steps)
        const base = feedParser(baseParser, steps)
        if (now.reasoning !== base.reasoning) differences.push(`reasoning of ${JSON.stringify(output)} split ${split}: ${JSON.stringify(now.reasoning)} against the base ${JSON.stringify(base.reasoning)}`)
        if (contentMustEqualBase(output) && now.content !== base.content) {
          differences.push(`content of ${JSON.stringify(output)} split ${split}: ${JSON.stringify(now.content)} against the base ${JSON.stringify(base.content)}`)
        }
      }
    }
    assert.deepEqual(differences, [])
  })

  it('CHEF-C-030.4 the fixture set holds outputs with a <think> after the opening window, and their content equals the base', () => {
    const late = parserFixtureOutputs().filter((output) => output.indexOf('<think>') >= 30)
    assert.ok(late.length > 0, 'the fixture set holds an output whose <think> comes after the window')
    for (const output of late) {
      for (const split of SPLITS) {
        const steps = splitText(output, split)
        assert.equal(feedParser(parser, steps).content, feedParser(baseParser, steps).content, `${JSON.stringify(output)} split ${split}`)
      }
    }
  })

  it('CHEF-C-030.5 outputs ending mid-tag release their held text at the end, as the base does', () => {
    const midTag = ['Hi <thi', '<think>ab</thi', `<think>incomplete reasoning`, '<|channel|>analysis<|message|>r<|end|><|start|>assi']
    for (const output of midTag) {
      for (const split of SPLITS) {
        const steps = splitText(output, split)
        const now = feedParser(parser, steps)
        const base = feedParser(baseParser, steps)
        assert.equal(now.reasoning, base.reasoning, `reasoning of ${JSON.stringify(output)} split ${split}`)
        if (contentMustEqualBase(output)) assert.equal(now.content, base.content, `content of ${JSON.stringify(output)} split ${split}`)
      }
    }
  })

  it('CHEF-C-030.7 the base parser gives the base side of rh-032 to rh-036, and the classification of each equals the vector', () => {
    for (const vector of chefCases<HoldInput & { compare_base?: boolean }, HoldExpect>('chef_reply_hold').filter((c) => c.input.compare_base)) {
      const fed = feedParser(baseParser, stepsOf(vector.input))
      assert.deepEqual({ reasoning: fed.reasoning, content: fed.content }, vector.expect.base, `${vector.id}: the base parser`)
      assert.equal(contentMustEqualBase(vector.input.text ?? ''), vector.expect.content_must_equal, `${vector.id}: classification`)
    }
  })
})
