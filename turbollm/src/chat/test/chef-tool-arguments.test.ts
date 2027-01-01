// vector chef_tool_args (chat RP-33, CHEF-C-020, CHEF-C-021, CHEF-C-102) against the pure argument reader the seam
// plan names (section 3.4: src/chat/tool-arguments.ts, readToolArguments(name, text)): empty text is no arguments,
// text that parses is passed on as today, anything else is answered with string:chef.tool.args_not_json naming the
// tool, the parser's message and the text cut to value:chef.tool_args.excerpt_chars characters.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { chefCases, chefString, chefValue, spelledText } from './test-support/chef-vectors'
import { plannedExport, plannedModule } from './test-support/planned-module'

type ReadToolArguments = (name: string, text: string) => { args: unknown } | { error: string }

interface ArgsInput {
  tool: string
  text: string | { prefix: string; repeat: string; times: number }
}

interface ArgsExpect {
  runs: boolean
  args?: unknown
  result?: string
}

async function readToolArguments(): Promise<ReadToolArguments> {
  const module = await plannedModule<Record<string, unknown>>(new URL('../tool-arguments.ts', import.meta.url), '3.4')
  return plannedExport<ReadToolArguments>(module, 'readToolArguments', '3.4')
}

/** Asserts `result` is the vector's result with `{detail}` filled by a non-empty parser message. */
function assertResult(result: string, expected: string, id: string): void {
  const [before, after] = expected.split('{detail}')
  assert.ok(result.startsWith(before), `${id}: ${JSON.stringify(result)} starts with ${JSON.stringify(before)}`)
  assert.ok(result.endsWith(after), `${id}: ${JSON.stringify(result)} ends with ${JSON.stringify(after)}`)
  const detail = result.slice(before.length, result.length - after.length)
  assert.ok(detail.length > 0, `${id}: the parser's message fills {detail}`)
}

const cases = chefCases<ArgsInput, ArgsExpect>('chef_tool_args')

describe('vector chef_tool_args', () => {
  it('CHEF-C-021.2 the vector results are string:chef.tool.args_not_json filled with the tool and the excerpt', () => {
    const template = chefString('chef.tool.args_not_json')
    for (const c of cases.filter((v) => !v.expect.runs)) {
      const filled = template.replace('{tool}', c.input.tool).replace('{excerpt}', [...spelledText(c.input.text)].slice(0, chefValue('chef.tool_args.excerpt_chars')).join(''))
      assert.equal(filled, c.expect.result, c.id)
    }
  })

  for (const c of cases) {
    const criterion = c.expect.runs ? 'CHEF-C-020' : 'CHEF-C-021'
    it(`${criterion} ${c.id} ${c.note}`, async () => {
      const read = await readToolArguments()
      const answer = read(c.input.tool, spelledText(c.input.text))
      if (c.expect.runs) {
        assert.deepEqual(answer, { args: c.expect.args }, c.id)
        return
      }
      assert.ok('error' in answer, `${c.id}: the text is answered with an error, not run: ${JSON.stringify(answer)}`)
      assertResult(answer.error, c.expect.result ?? '', c.id)
    })
  }
})
