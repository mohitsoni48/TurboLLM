// A key press that names no element (flow:unlisted-focus): on a control the page outline does not list, on a focus that
// cannot be classified, and with nothing focused. Each page records what is done to it at /chosen.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { call, finish } from '../test-support/tests/computer-fakes'
import { takeFixtureTurn } from '../test-support/tests/computer-browsers'
import { createHarness } from '../test-support/tests/computer-harness'
import { BOTH_SPELLINGS, pageWorld, TASK, type World } from '../test-support/tests/computer-world'

await takeFixtureTurn()

const PAGE = 'http://localhost:6997/page'
const RECORD = `<script>const chosen = () => fetch('/chosen')</script>`
const choices = (w: World) => w.fixtures.hit('/chosen').length

/** The control marked data-c gets the focus; what a key does to it, or to its group, is recorded. */
const FOCUS = (root: string) => `
  const c = ${root}.querySelector('[data-c]')
  const form = c.closest('form')
  if (form) form.addEventListener('submit', (e) => { e.preventDefault(); chosen() })
  else if (c.matches('select,input')) ${root}.addEventListener('change', chosen, true)
  else c.addEventListener('click', chosen)
  c.focus(); fetch('/focused')`

const PLACES = {
  listed: (control: string) => `${control}<script>{${FOCUS('document')}}</script>`,
  'past the listed elements': (control: string) =>
    `${'<button>x</button>'.repeat(200)}${control}<script>{${FOCUS('document')}}</script>`,
  'inside a closed part of the page': (control: string) => `<div id=h></div><script>{
    const r = h.attachShadow({ mode: 'closed' }); r.innerHTML = ${JSON.stringify(control)}; ${FOCUS('r')}
  }</script>`,
}

interface Control {
  what: string
  markup: string
  key: string
  risk: string
}

const CONTROLS: Control[] = [
  { what: 'a button with a risky name', markup: '<button data-c>Delete account</button>', key: 'Enter', risk: 'name' },
  { what: 'a form that is not a search', markup: '<form method=post action="/submitted"><button data-c>Go</button></form>', key: 'Enter', risk: 'form' },
  { what: 'a button with no readable name', markup: '<button data-c style="width:40px;height:20px"></button>', key: 'Enter', risk: 'unnamed-button' },
  {
    what: 'a radio button a key would choose',
    markup: '<input type=radio name=plan aria-label="Monthly" data-c><input type=radio name=plan aria-label="Erase everything">',
    key: 'ArrowDown', risk: 'name',
  },
  {
    what: 'a list entry a key would choose',
    markup: '<select aria-label="Action" data-c><option>Sort by date</option><option>Delete account</option></select>',
    key: 'ArrowDown', risk: 'name',
  },
]

async function onPage(t: TestContext, markup: string) {
  const w = await pageWorld(t)
  if (w) w.fixtures.routes['/page'] = RECORD + markup
  return w
}

function assertUnlisted(w: World, place: string): void {
  if (place === 'listed') return
  const names = w.listed().map((e) => e.name)
  if (place === 'past the listed elements') assert.deepEqual([names.length, new Set(names)], [200, new Set(['x'])])
  else assert.deepEqual(names, [])
}

async function assertAsks(w: World, id: string, run: Awaited<ReturnType<World['pressFocused']>>['run'], risk: string) {
  assert.equal(choices(w), 0, `done with no approval; state=${run.state}`)
  assert.equal(run.state, 'waiting_approval', 'the run did not ask')
  assert.deepEqual(run.pending?.risks, [risk])
  await w.answerAll(id, 'allow')
  await sleep(500)
  assert.equal(choices(w), 1, 'Allow did not press exactly once')
}

for (const { what, markup, key, risk } of CONTROLS) {
  for (const [place, page] of Object.entries(PLACES)) {
    test(`CU-C-016.15 ${key} naming no element on ${what} ${place} asks before it is done`, async (t) => {
      const w = await onPage(t, page(markup))
      if (!w) return
      const { id, run } = await w.pressFocused(PAGE, key)
      assertUnlisted(w, place)
      await assertAsks(w, id, run, risk)
    })
  }
}

for (const [place, page] of Object.entries(PLACES)) {
  test(`CU-C-016.15 Enter on an ordinary button ${place} asks nothing`, async (t) => {
    const w = await onPage(t, page('<button data-c>Show more</button>'))
    if (!w) return
    const { run } = await w.pressFocused(PAGE, 'Enter')
    assertUnlisted(w, place)
    assert.equal(run.state, 'finished', JSON.stringify(run.pending))
    assert.equal(choices(w), 1)
  })
}

test('CU-C-016.15 Deny leaves an unlisted risky control unpressed', async (t) => {
  const w = await onPage(t, PLACES['past the listed elements']('<button data-c>Delete account</button>'))
  if (!w) return
  const { id, run } = await w.pressFocused(PAGE, 'Enter')
  assert.equal(run.state, 'waiting_approval')
  await w.answerAll(id, 'deny')
  await sleep(500)
  assert.equal(choices(w), 0)
})

// ── A focus that cannot be classified ──────────────────────────────────────────────────────────────────────────

/** A frame from another site with nothing of its own focused, and a handler on its document. */
async function onForeignFrame(t: TestContext) {
  const w = await onPage(t, `<iframe src="http://127.0.0.1:6997/inner" style="width:300px;height:80px"></iframe>
    <script>const f = document.querySelector('iframe'); f.onload = () => { f.focus(); fetch('/focused') }</script>`)
  if (w) w.fixtures.routes['/inner'] = `<script>addEventListener('keydown', () => fetch('/chosen'))</script>Framed`
  return w
}

for (const [spelling, key] of [['Enter', 'Enter'], ['Space', ' ']]) {
  test(`CU-C-016.16 ${spelling} with the focus in a frame from another site asks as unclassified`, async (t) => {
    const w = await onForeignFrame(t)
    if (!w) return
    const { id, run } = await w.pressFocused(PAGE, key, BOTH_SPELLINGS)
    await assertAsks(w, id, run, 'unclassified')
  })

  test(`CU-C-016.16 ${spelling} with the focus on a control with no role asks as unclassified`, async (t) => {
    const w = await onPage(t, `<div tabindex=0 id=c onkeydown="chosen()">Open panel</div>
      <script>c.focus(); fetch('/focused')</script>`)
    if (!w) return
    const { id, run } = await w.pressFocused(PAGE, key)
    await assertAsks(w, id, run, 'unclassified')
  })

  test(`CU-C-016.16 ${spelling} asks as unclassified when the browser cannot tell what has the focus`, async () => {
    const h = await createHarness()
    Object.assign(h.page, { inspect: async () => { throw new Error('gone') } })
    h.model.script = [call('press_key', { key }), finish()]
    const id = await h.start('Look')
    const request = await h.pending(id)
    assert.ok(request.risks?.includes('unclassified'), JSON.stringify(request))
    assert.deepEqual(h.page.acts, [])
    await h.stop(id)
  })
}

for (const key of ['ArrowDown', 'a']) {
  test(`CU-C-016.16 the key ${key} with the focus in a frame from another site asks nothing`, async (t) => {
    const w = await onForeignFrame(t)
    if (!w) return
    const { run } = await w.pressFocused(PAGE, key, BOTH_SPELLINGS)
    assert.equal(run.state, 'finished', JSON.stringify(run.pending))
    assert.equal(choices(w), 1)
  })
}

// ── Nothing focused ────────────────────────────────────────────────────────────────────────────────────────────

for (const [spelling, key] of [['Enter', 'Enter'], ['Space', ' ']]) {
  for (const [what, markup, done] of [
    ['a page with no key handler', '<button onclick="chosen()">Delete account</button>', 0],
    ['a page with its own key handler', `<script>addEventListener('keydown', () => chosen())</script><button>Delete account</button>`, 1],
  ] as const) {
    test(`CU-C-016.17 ${spelling} with nothing focused on ${what} asks nothing`, async (t) => {
      const w = await onPage(t, markup)
      if (!w) return
      const { run } = await w.firstStop([w.open(PAGE), call('press_key', { key })], TASK)
      await sleep(500)
      assert.equal(run.state, 'finished', JSON.stringify(run.pending))
      assert.equal(choices(w), done)
    })
  }
}
