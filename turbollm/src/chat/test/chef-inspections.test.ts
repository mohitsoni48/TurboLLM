// The inspection checks of chat-engine-fixes that read the daemon's program source (checks.md inspect:*): the generate
// tools import their tool types (CHEF-C-002.2), the chat's media port holds no query text (CHEF-C-095.3), the daemon
// has no built-in graph or boot-time workflow list (CHEF-C-071.2), and one module publishes mgen.availability
// (CHEF-C-081.4). Each fails on the base for the reason the plan names.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { programSources, source } from './test-support/source-files'

describe('inspect:chef-source', () => {
  it('CHEF-C-002.2 generate-tools.ts declares no tool types of its own and imports TurnToolCall and TurnToolOutcome from tools/turn-tool', () => {
    const text = source('chat/media/generate-tools.ts')
    assert.deepEqual(text.split('\n').filter((line) => /^type\s+TurnTool(Call|Outcome)\b/.test(line)), [], 'no local declarations of the two types')
    assert.match(text, /import type \{[^}]*\bTurnToolCall\b[^}]*\} from '\.\.\/\.\.\/tools\/turn-tool'/)
    assert.match(text, /import type \{[^}]*\bTurnToolOutcome\b[^}]*\} from '\.\.\/\.\.\/tools\/turn-tool'/)
    const turnTool = source('tools/turn-tool.ts')
    assert.match(turnTool, /export type TurnToolCall\b/)
    assert.match(turnTool, /export type TurnToolOutcome\b/)
  })

  it("CHEF-C-095.3 the chat's media port holds no database query text; it asks the media repository", () => {
    const port = source('chat/media/chat-media-port.ts')
    assert.doesNotMatch(port, /\bSELECT\b|\.prepare\(|db\.handle/, 'chat-media-port.ts holds query text')
    assert.match(port, /repo\.chatReferencesMedia\(/, 'the port calls the repository read')
    assert.match(source('media/store/media-repository.ts'), /chatReferencesMedia\(/)
  })

  it('CHEF-C-071.2 the media boot options offer no workflow list, and no media program code builds a graph naming a fixed checkpoint file', () => {
    const boot = source('media/media-boot.ts')
    assert.doesNotMatch(boot, /^\s*workflows\?:/m, 'MediaSeam offers a workflows list')
    assert.doesNotMatch(boot, /legacyWorkflows/)
    const naming = programSources('media').filter(([, text]) => /\.safetensors\b/.test(text)).map(([path]) => path)
    assert.deepEqual(naming, [], 'media program files naming a checkpoint file')
  })

  it('CHEF-C-081.4 one daemon module publishes mgen.availability, and no other source publishes it', () => {
    const publishers = programSources()
      .filter(([, text]) => /publish\(\{\s*name:\s*'mgen\.availability'/.test(text))
      .map(([path]) => path)
    assert.deepEqual(publishers, ['media/availability-owner.ts'])
  })
})
