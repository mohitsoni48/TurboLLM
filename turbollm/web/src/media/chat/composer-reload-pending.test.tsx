// The chat composer and model picker while a render has the chat model unloaded (MGEN-C-036.9, MGEN-C-080.3), after
// the owner's clarify of revision 48: "Composer during a render that unloaded the chat model: show While the image
// renders the chat model is unloaded. It loads again when the render ends. with Send disabled, new key
// mgen.composer.reload_pending, and the model picker shows the model name, not Load a model."
//
// The real app's chat screen over the fake chat daemon in the state the real daemon reports during such a render
// (real-app check of 0e9a8926, step1b.log at 33 s): the status read's engine reads `reload_pending` with
// `pendingReload { modelKey, modelName }` and no loaded model; the queue runs a rendering job with the queue's GPU hold,
// and the queue status names no model (it names one only while reloading).
//
// Mechanism: ChatScreen reads a stopped engine with no model as "no model" (placeholder `Load a model to start
// chatting`, picker label `Load a model`); the fix reads the pending reload and its model name.
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeChatApp } from '../../test/mgch-chat-app'
import type { ChatDaemonOptions } from '../../test/mgch-chat-daemon'
import { composerInput, findNew, openComposerChat } from '../../test/mgch-composer-driver'
import { focusTarget } from '../../test/mgen-a11y'
import { MGEN_STRINGS } from '../mgen-strings'

vi.setConfig({ testTimeout: 30_000 })

afterEach(closeChatApp)

const KEY = 'mgen.composer.reload_pending'
/** The text as the owner's clarify of revision 48 gives it. */
const CLARIFIED_TEXT = 'While the image renders the chat model is unloaded. It loads again when the render ends.'
const MODEL_NAME = 'Qwen3 1.7B 4bit MLX'
const MODEL_KEY = 'qwen3 1.7b 4bit mlx|mlx-4bit|968080210'

const RENDER_UNLOADED_CHAT_MODEL: ChatDaemonOptions = {
  model: null,
  engine: { id: 'mlx', name: 'MLX (mlx-lm 0.32.2)', state: 'reload_pending', pendingReload: { modelKey: MODEL_KEY, modelName: MODEL_NAME } },
  scene: { phase: 'running', hold_reason: 'queue', model: null, queued: 0, running: { id: 'job-rendering', stage: 'rendering', step: 8, total: 20, percent: 62 } },
}

/** The chat header's model picker: the menu button that names the loaded model or offers to load one. */
function modelPicker(): HTMLElement {
  const pickers = screen.getAllByRole('button').filter((button) => button.getAttribute('aria-haspopup') === 'menu' && /Load a model|Loaded model|Qwen3/.test(button.textContent ?? ''))
  expect(pickers, 'one model picker in the chat header').toHaveLength(1)
  return pickers[0]
}

describe('the composer during a render that unloaded the chat model (clarify rev 48)', () => {
  it(`MGEN-C-036.9 (clarify rev 48) the composer shows ${KEY} with Send disabled`, async () => {
    const { daemon } = await openComposerChat(RENDER_UNLOADED_CHAT_MODEL)
    const user = userEvent.setup()

    const input = await composerInput()
    await waitFor(() => expect(input.placeholder).toBe(CLARIFIED_TEXT), { timeout: 5_000 })
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, 'hello')
    expect(focusTarget(await findNew('chat.composer.send')), 'Send while the chat model is unloaded for the render').toBeDisabled()
    await user.type(input, '{Enter}')
    expect(daemon.sends(), 'no chat message is sent while the chat model is unloaded').toHaveLength(0)
    expect(MGEN_STRINGS[KEY], `the mgen strings table holds ${KEY} with the clarified text`).toBe(CLARIFIED_TEXT)
  })

  it('MGEN-C-036.9 (clarify rev 48) the model picker shows the unloaded model\'s name, not Load a model', async () => {
    await openComposerChat(RENDER_UNLOADED_CHAT_MODEL)
    await composerInput()

    await waitFor(() => expect(modelPicker().textContent?.trim()).toBe(MODEL_NAME), { timeout: 5_000 })
  })
})
