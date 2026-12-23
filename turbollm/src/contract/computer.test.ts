// The contract is types only, so the risk reasons it names are read from its source. Each one must have the words
// the approval screen shows under "Why it asks".
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'
import { RISK_NAMES } from '../../web/src/screens/computer/labels'

function contractRiskSignals(): string[] {
  const code = readFileSync(new URL('./computer.ts', import.meta.url), 'utf8')
  const source = ts.createSourceFile('computer.ts', code, ts.ScriptTarget.Latest, true)
  const alias = source.statements.filter(ts.isTypeAliasDeclaration).find((type) => type.name.text === 'RiskSignal')
  assert.ok(alias && ts.isUnionTypeNode(alias.type), 'the contract names RiskSignal as a union')
  return alias.type.types.map((member) => {
    assert.ok(ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal), 'each risk signal is a string')
    return member.literal.text
  })
}

test('CU-C-017.1 the contract names unclassified, for a target TurboLLM cannot classify', () => {
  assert.ok(contractRiskSignals().includes('unclassified'), 'RiskSignal has no unclassified')
})

test('CU-C-017.1 every risk signal the contract names, and unclassified, has the words the approval shows', () => {
  const words: Record<string, string | undefined> = RISK_NAMES
  const signals = new Set([...contractRiskSignals(), 'unclassified'])
  assert.deepEqual([...signals].filter((signal) => !words[signal]?.trim()), [])
  assert.equal(words.unclassified, 'TurboLLM cannot tell what this would do')
})
