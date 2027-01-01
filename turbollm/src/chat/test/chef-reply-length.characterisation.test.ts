// characterisation: flow:chef-reply-length-explicit (CHEF-C-096, CHEF-C-114). An explicit max tokens is sent as today,
// on every request of a turn (the tool round, the reasoning-only round and the extra pass): the chat's own value capped
// by a non-zero Settings Max response tokens, or the Settings value when the chat sets none; and an engine that is not
// short-default with no explicit value asks for no length. Driven through the real send and conversation routes on the
// engine-kind stub as `mlx` (short-default) and `llama-server` (not). Passes on the base and must pass after CHEF-C-114.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { chefValue } from './test-support/chef-vectors'
import { EngineKindDaemon } from './test-support/engine-kind-daemon'
import { lengthsOfToolTurn } from './test-support/reply-length-turns'

const WINDOW = 40960
const MAX_TOKENS = chefValue('chef.reply.max_tokens')

describe('flow:chef-reply-length-explicit (characterisation)', () => {
  it('CHEF-C-096.1 on mlx with Settings Max response tokens 2048 and no chat value, each request of a send asks for 2048 (rl-001)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW, settingsMax: 2048 })

    const lengths = await lengthsOfToolTurn(daemon, daemon.conversation(), 'find a fox')

    assert.deepEqual(lengths, [2048, 2048, 2048])
  })

  it('CHEF-C-096.2 on mlx with Settings 0 and a chat max tokens of 1000, each request asks for 1000 (rl-002)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW, settingsMax: 0 })
    const conv = daemon.conversation()
    await daemon.setSampling(conv, { max_tokens: 1000 })

    const lengths = await lengthsOfToolTurn(daemon, conv, 'again')

    assert.deepEqual(lengths, [1000, 1000, 1000])
  })

  it('CHEF-C-096.3 on mlx with Settings 800 and a chat max tokens of 1000, each request asks for 800 (rl-003)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW, settingsMax: 800 })
    const conv = daemon.conversation()
    await daemon.setSampling(conv, { max_tokens: 1000 })

    const lengths = await lengthsOfToolTurn(daemon, conv, 'once more')

    assert.deepEqual(lengths, [800, 800, 800])
  })

  it('CHEF-C-096.3 on llama-server with Settings 800 and a chat max tokens of 1000, each request asks for 800', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'llama-server', contextWindow: WINDOW, settingsMax: 800 })
    const conv = daemon.conversation()
    await daemon.setSampling(conv, { max_tokens: 1000 })

    const lengths = await lengthsOfToolTurn(daemon, conv, 'capped')

    assert.deepEqual(lengths, [800, 800, 800])
  })

  it('CHEF-C-096.3 a chat value under the Settings cap is kept: Settings 4000 and a chat value of 1000 ask for 1000 (rl-004)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'llama-server', contextWindow: WINDOW, settingsMax: 4000 })
    const conv = daemon.conversation()
    await daemon.setSampling(conv, { max_tokens: 1000 })

    const lengths = await lengthsOfToolTurn(daemon, conv, 'under the cap')

    assert.deepEqual(lengths, [1000, 1000, 1000])
  })

  it('CHEF-C-096.4 on llama-server, which is not short-default, with no explicit max tokens no request names a reply length (rl-005)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'llama-server', contextWindow: WINDOW, settingsMax: 0 })

    const lengths = await lengthsOfToolTurn(daemon, daemon.conversation(), 'plain')

    assert.deepEqual(lengths, [null, null, null])
    for (const body of daemon.engine.bodies()) assert.equal('max_completion_tokens' in body, false, 'nor under another key')
  })

  it('CHEF-C-096 rl-019 an explicit value below value:chef.reply.min_tokens still wins on mlx: a chat max tokens of 100 asks for 100', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW, settingsMax: 0 })
    const conv = daemon.conversation()
    await daemon.setSampling(conv, { max_tokens: 100 })

    const lengths = await lengthsOfToolTurn(daemon, conv, 'short')

    assert.deepEqual(lengths, [100, 100, 100])
  })

  it('CHEF-C-096.5 on mlx with a 40960 window, Settings 16000 and no chat value, each request asks for 16000: value:chef.reply.max_tokens does not cap an explicit max tokens (rl-020)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW, settingsMax: 16000 })

    const lengths = await lengthsOfToolTurn(daemon, daemon.conversation(), 'long')

    assert.ok(16000 > MAX_TOKENS, 'precondition: the explicit value is above the ceiling')
    assert.deepEqual(lengths, [16000, 16000, 16000])
  })

  it('CHEF-C-096.5 on mlx with a 40960 window, Settings 0 and a chat max tokens of 20000, each request asks for 20000 (rl-021)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW, settingsMax: 0 })
    const conv = daemon.conversation()
    await daemon.setSampling(conv, { max_tokens: 20000 })

    const lengths = await lengthsOfToolTurn(daemon, conv, 'longer')

    assert.deepEqual(lengths, [20000, 20000, 20000])
  })
})
