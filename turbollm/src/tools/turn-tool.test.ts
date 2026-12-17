// The TurnTool port (GitHub #341, architecture §3.2): a tool that exists for one chat turn only. It is types only, so
// this pins the declared shape; tsc checks that a minimal implementation satisfies it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import ts from 'typescript'
import type { TurnTool } from './turn-tool'

const echoTool = {
  name: 'echo',
  definition: () => ({ type: 'function', function: { name: 'echo' } }),
  run: async (args: Record<string, unknown>) => ({ result: String(args.text) }),
} satisfies TurnTool

/** The source file of the port, parsed. */
function turnToolSource(): ts.SourceFile {
  const text = readFileSync(join(import.meta.dirname, 'turn-tool.ts'), 'utf8')
  return ts.createSourceFile('turn-tool.ts', text, ts.ScriptTarget.Latest, true)
}

test('the turn-tool port exports only the TurnTool interface and no runtime code', () => {
  const statements = turnToolSource().statements.filter((s) => !ts.isImportDeclaration(s))
  assert.equal(statements.length, 1)
  const [port] = statements
  assert.ok(ts.isInterfaceDeclaration(port))
  assert.equal(port.name.text, 'TurnTool')
})

test('a TurnTool has a name, a definition and a run', () => {
  const port = turnToolSource().statements.find(ts.isInterfaceDeclaration)
  const members = port?.members.map((m) => (m.name as ts.Identifier).text).sort()
  assert.deepEqual(members, ['definition', 'name', 'run'])
})

test('a TurnTool runs with its arguments and returns a result', async () => {
  const { result } = await echoTool.run({ text: 'hi' })
  assert.equal(result, 'hi')
  assert.equal(echoTool.definition().function.name, echoTool.name)
})
