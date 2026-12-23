// A key press activates whatever it lands on, however the key is spelled. The browser library maps "\r" and "\n" to
// Enter, so they ask exactly when Enter does.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { button, call, finish, type PageElement } from '../test-support/tests/computer-fakes'
import { createHarness } from '../test-support/tests/computer-harness'

const ENTER_SPELLINGS = [['carriage return', '\r'], ['line feed', '\n']] as const

/** The run after the model pressed `key` on `element`: stopped at a request, or ended without one. */
async function pressed(key: string, element: PageElement, args: Record<string, unknown> = { ref: element.ref }) {
  const h = await createHarness()
  h.page.elements = [element]
  h.model.script = [call('press_key', { key, ...args }), finish()]
  const id = await h.start('Look around')
  const run = await h.until(id, (r) => r.pending !== null || r.state !== 'running', 'a request or the end')
  return { h, id, run }
}

const form = { method: 'get' as const, searchRole: false, singleSearchBox: false }
const CASES: { title: string; risk: string; element: PageElement }[] = [
  { title: 'CU-C-015.1 CU-C-016.1 a button named Delete account', risk: 'name', element: button('e1', 'Delete account') },
  { title: 'CU-C-016.8 a button named Payment', risk: 'name', element: button('e1', 'Payment') },
  { title: 'CU-C-016.3 a button with no readable name', risk: 'unnamed-button', element: button('e1', '') },
  { title: 'CU-C-016.2 the button of a GET form that is no search', risk: 'form', element: button('e1', 'Continue', { form }) },
  { title: 'CU-C-016.2 a field of a GET form that is no search', risk: 'form', element: { ref: 'e1', kind: 'field', name: 'Query', form } },
]

for (const [spelling, key] of ENTER_SPELLINGS) {
  for (const { title, risk, element } of CASES) {
    test(`${title}: a ${spelling} asks before anything is pressed`, async () => {
      const { h, id, run } = await pressed(key, element)
      assert.deepEqual(h.page.acts, [], 'the key was pressed with no approval')
      assert.equal(run.state, 'waiting_approval')
      assert.deepEqual(run.pending?.risks, [risk])
      await h.stop(id)
    })
  }

  test(`CU-C-015.1 CU-C-016.1 a ${spelling} with no element named asks about the focused button`, async () => {
    const focused = { ...button('e1', 'Delete account'), focused: true } as PageElement
    const { h, id, run } = await pressed(key, focused, {})
    assert.deepEqual(h.page.acts, [], 'the key was pressed with no approval')
    assert.equal(run.state, 'waiting_approval')
    assert.equal(run.pending?.target, 'Delete account')
    await h.stop(id)
  })
}

test('characterisation: a carriage return on an ordinary button does not ask', async () => {
  const { h, run } = await pressed('\r', button('e1', 'Next page'))
  assert.equal(run.state, 'finished')
  assert.equal(h.page.acts.length, 1)
})
