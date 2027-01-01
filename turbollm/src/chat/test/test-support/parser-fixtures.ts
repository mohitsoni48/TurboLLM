// The parser's fixture set of inspect:chef-parser-fixture-equivalence (CHEF-C-030.7): every model output the base
// commit's parser tests (src/chat/parser.test.ts) feed, written out whole, and every chef_reply_hold vector input
// joined. Each output is fed whole, per character and in chunks of 7.
import { INTERRUPTED_MARK, INTERRUPTED_UNANSWERED } from '../../interruption-marks'
import { chefCases } from './chef-vectors'
import type { FeedStep } from './parser-feed'

const THINK_OPEN = '<think>'
const THINK_CLOSE = '</think>'
export const CHANNEL_OPEN = '<|channel|>analysis<|message|>'
export const CHANNEL_CLOSE = '<|end|>'
export const FINAL_MARKER = '<|start|>assistant<|channel|>final<|message|>'

const PARSER_TEST_OUTPUTS: readonly string[] = [
  `${THINK_OPEN}chain of thought${THINK_CLOSE}final answer`,
  `preamble${THINK_OPEN}reasoning${THINK_CLOSE}answer`,
  '<think>inner</think>out',
  `${THINK_OPEN}text</think>`,
  `${THINK_OPEN}partial`,
  `${CHANNEL_OPEN}deep thinking${CHANNEL_CLOSE}${FINAL_MARKER}the answer`,
  `${CHANNEL_OPEN}r${CHANNEL_CLOSE}${FINAL_MARKER}content`,
  `${CHANNEL_OPEN}step one. step two.${CHANNEL_CLOSE}${FINAL_MARKER}answer part1 answer part2`,
  `${CHANNEL_OPEN}r${CHANNEL_CLOSE}${FINAL_MARKER}answer`,
  `${CHANNEL_OPEN}reasoning${CHANNEL_CLOSE}\n${FINAL_MARKER}the answer`,
  `${CHANNEL_OPEN}r${CHANNEL_CLOSE}   \n\t${FINAL_MARKER}answer`,
  `${CHANNEL_OPEN}r${CHANNEL_CLOSE}\n${FINAL_MARKER}part1 part2`,
  `${CHANNEL_OPEN}r${CHANNEL_CLOSE}junk_no_skip_tokennext chunk`,
  `${CHANNEL_OPEN}r${CHANNEL_CLOSE}${FINAL_MARKER.slice(0, 15)}`,
  `${CHANNEL_OPEN}r${CHANNEL_CLOSE}${FINAL_MARKER.slice(0, 10)}`,
  `${THINK_OPEN}incomplete reasoning`,
  `${THINK_OPEN}r${THINK_CLOSE}response`,
  'Hello',
  'A'.repeat(40),
  'Short. More text that pushes past the lookahead threshold now.',
  `${THINK_OPEN}thought${THINK_CLOSE}`,
  `${CHANNEL_OPEN}thought${CHANNEL_CLOSE}${FINAL_MARKER}`,
  'A plain response with no reasoning tags whatsoever, just regular content.',
  INTERRUPTED_UNANSWERED,
  INTERRUPTED_MARK,
  `  "${INTERRUPTED_UNANSWERED}"`,
  `${INTERRUPTED_UNANSWERED}\n\nTokyo is the capital of Japan.`,
  `${INTERRUPTED_MARK} Sure, go on.`,
  `${INTERRUPTED_UNANSWERED}\n\n\`\`\`js\nconsole.log(1)\n\`\`\`\nThat prints 1.`,
  `${INTERRUPTED_MARK} "To be or not to be" is a line from Hamlet.`,
  `"${INTERRUPTED_MARK}" "Yes," I said.`,
  `${THINK_OPEN}they asked again${THINK_CLOSE}${INTERRUPTED_UNANSWERED}Yes.`,
  INTERRUPTED_UNANSWERED.slice(0, 40),
  '[Tokyo](https://example.com) is big.',
  '[interrupted twice, I think] fine',
  '"Quoted," she said.',
  '[',
  `You said ${INTERRUPTED_MARK} earlier.`,
  'Let me check that.',
  'Hi. More.',
  `${THINK_OPEN}weighing it`,
]

interface HoldInput {
  chunks?: FeedStep[]
  text?: string
  tags?: unknown
}

/** Every fixture output: the parser tests' outputs, then each vector input (with the parser's own tags) joined. */
export function parserFixtureOutputs(): string[] {
  const vectorOutputs = chefCases<HoldInput>('chef_reply_hold')
    .filter((c) => c.input.tags === undefined)
    .map((c) => c.input.text ?? (c.input.chunks ?? []).filter((step): step is string => typeof step === 'string').join(''))
  return [...new Set([...PARSER_TEST_OUTPUTS, ...vectorOutputs])]
}

/** Whether CHEF-C-030.7 requires the output's joined content to equal the base parser's: it has no channel closer
 *  after a channel opener, or that first closer is followed directly by the whole final marker or by nothing. */
export function contentMustEqualBase(output: string): boolean {
  const opener = output.indexOf(CHANNEL_OPEN)
  if (opener < 0) return true
  const closer = output.indexOf(CHANNEL_CLOSE, opener + CHANNEL_OPEN.length)
  if (closer < 0) return true
  const rest = output.slice(closer + CHANNEL_CLOSE.length)
  return rest === '' || rest.startsWith(FINAL_MARKER)
}
