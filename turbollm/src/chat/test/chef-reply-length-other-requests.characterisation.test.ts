// characterisation: flow:chef-reply-length-other-requests and the caller half of inspect:chef-short-default-kinds
// (CHEF-C-097.6, CHEF-C-114). Requests other than a chat conversation turn keep today's request on a short-default
// engine: the title request asks for 32 tokens and the compaction request for 1024 (rl-014, rl-015), as the base does,
// driven through the real send and compact routes on the engine-kind stub as `mlx`. Routine runs and the extension
// generation path (rl-016, rl-018) build their turns in src/routines/chat-runner.ts and src/ext/generation.ts; the
// inspection reads those callers and the engine field mapping, which must hold no reply length code (the plan's
// opt-in `replyLength: 'fillContext'` is passed only by the chat's runGeneration). Passes on the base and must pass
// after CHEF-C-114.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { EngineKindDaemon } from './test-support/engine-kind-daemon'
import {
  askedLength,
  COMPACTION_LENGTH,
  CONTEXT_RULE_NAMES,
  compactionRequest,
  daemonSource,
  OTHER_CALLERS,
  TITLE_LENGTH,
  titleRequest,
} from './test-support/reply-length-turns'

describe('flow:chef-reply-length-other-requests (characterisation)', () => {
  it('CHEF-C-097.6 a title request made on mlx asks for the same reply length as before the change, 32 tokens (rl-014)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: 40960, autoTitles: true })

    assert.equal(askedLength(await titleRequest(daemon)), TITLE_LENGTH)
  })

  it('CHEF-C-097.6 a compaction request made on mlx asks for the same reply length as before the change, 1024 tokens (rl-015)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: 4096 })

    assert.equal(askedLength(await compactionRequest(daemon)), COMPACTION_LENGTH)
  })
})

describe('inspect:chef-short-default-kinds, callers (characterisation)', () => {
  it('CHEF-C-097.6 the routine runner, the extension generation path, titles, compaction and memory build their requests with no reply length code (rl-016, rl-018)', () => {
    for (const caller of Object.values(OTHER_CALLERS)) {
      assert.doesNotMatch(daemonSource(caller), CONTEXT_RULE_NAMES, `${caller} holds no reply length code`)
    }
  })

  it('CHEF-C-114 the engine field mapping computes no context length: compat.ts holds no reply length rule', () => {
    assert.doesNotMatch(daemonSource('engines/compat.ts'), CONTEXT_RULE_NAMES)
  })
})
