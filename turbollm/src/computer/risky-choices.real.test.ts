// Choices that mean a risky action: an entry of a list or menu, a radio button or a checkbox, however it is chosen, and
// a target TurboLLM cannot classify. Each page records every choice made on it at /chosen.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { call, finish, type ModelReply } from '../test-support/tests/computer-fakes'
import { takeFixtureTurn } from '../test-support/tests/computer-browsers'
import { pageWorld, TASK, type World } from '../test-support/tests/computer-world'

await takeFixtureTurn()

const PAGE = 'http://localhost:6997/page'
const chosen = `fetch('/chosen')`
const focused = `onfocus="fetch('/focused')"`

/** The browser's own controls report a change of the selection or of a tick; page-built ones call `chosen()`. */
const recording = (markup: string) =>
  `<script>const chosen = () => ${chosen}; addEventListener('change', chosen, true)</script>${markup}`

type Action = (w: World) => () => ModelReply

const select = (name: string, value: string): Action => (w) => () => call('select', { ref: w.named(name), value })
const click = (name: string): Action => (w) => () => call('click', { ref: w.named(name) })
const press = (key: string, name: string): Action => (w) => () => call('press_key', { key, ref: w.named(name) })

const choices = (w: World) => w.fixtures.hit('/chosen').length

async function onPage(t: TestContext, markup: string) {
  const w = await pageWorld(t)
  if (w) w.fixtures.routes['/page'] = recording(markup)
  return w
}

async function assertAsksBeforeChoosing(w: World, id: string, run: Awaited<ReturnType<World['firstStop']>>['run'], risk: string) {
  await sleep(300)
  assert.equal(choices(w), 0, `chosen with no approval; state=${run.state}`)
  assert.equal(run.state, 'waiting_approval', 'the run did not ask')
  assert.ok(run.pending?.risks?.includes(risk as never), JSON.stringify(run.pending))
  await w.answerAll(id, 'allow')
  await sleep(500)
  assert.equal(choices(w), 1, 'Allow did not make the choice exactly once')
}

function asks(title: string, markup: string, action: Action, risk = 'name'): void {
  test(title, async (t) => {
    const w = await onPage(t, markup)
    if (!w) return
    const { id, run } = await w.firstStop([w.open(PAGE), action(w)])
    await assertAsksBeforeChoosing(w, id, run, risk)
  })
}

function goesUnasked(title: string, markup: string, action: Action, times = 1): void {
  test(title, async (t) => {
    const w = await onPage(t, markup)
    if (!w) return
    const { run } = await w.firstStop([w.open(PAGE), action(w)])
    await sleep(500)
    assert.equal(run.state, 'finished', JSON.stringify(run.pending))
    assert.equal(choices(w), times)
  })
}

// ── Choosing from a list ───────────────────────────────────────────────────────────────────────────────────────

const list = (entries: string, extra = '') => `<select aria-label="Action" ${extra}>${entries}</select>`
const PLAIN = '<option>Sort by date</option><option value="del">Delete account</option>'

asks('CU-C-016.9 choosing a list entry by its shown text asks first', list(PLAIN), select('Action', 'Delete account'))
asks('CU-C-016.9 choosing a list entry by its stored value asks first', list(PLAIN), select('Action', 'del'))
asks(
  'CU-C-016.9 another form of a risky word in a list entry asks first',
  list('<option>Sort by date</option><option>Payment</option>'), select('Action', 'Payment'),
)
asks(
  'CU-C-016.9 a risky word only in the accessible name of a list entry asks first',
  list('<option>Sort by date</option><option value=x aria-label="Send to everyone">Option 2</option>'), select('Action', 'x'),
)
asks(
  'CU-C-016.9 a click that lands on a risky entry of a list showing several asks first',
  list('<option>Sort by date</option><option>Delete account</option><option>Sort by name</option>', 'size=3'),
  click('Action'),
)

for (const [what, entry, value] of [
  ['an ordinary entry', '<option>Sort by name</option>', 'Sort by name'],
  ['an entry stored as a risky word but shown as Archive', '<option value="delete">Archive</option>', 'delete'],
  ['a risky word inside a longer word', '<option>Facebook</option>', 'Facebook'],
]) {
  goesUnasked(`characterisation: CU-C-016.9 ${what} is chosen unasked`, list(`<option>Sort by date</option>${entry}`), select('Action', value))
}

test('CU-C-016.9 an entry renamed while the request waits is not chosen', async (t) => {
  const w = await onPage(t, `${list(PLAIN)}<script>
    const poll = setInterval(async () => {
      if (!(await fetch('/armed')).ok) return
      clearInterval(poll); document.querySelector('option[value=del]').text = 'Erase everything'; fetch('/renamed')
    }, 100)</script>`)
  if (!w) return
  let armed = false
  w.fixtures.routes['/armed'] = (res) => res.writeHead(armed ? 200 : 404).end()
  const { id, run } = await w.firstStop([w.open(PAGE), select('Action', 'del')(w)])
  assert.equal(run.state, 'waiting_approval', `the run did not ask; chosen=${choices(w)}`)
  armed = true
  while (w.fixtures.hit('/renamed').length === 0) await sleep(50)
  const observed = w.h.model.inputs.length
  await w.h.answer(id, run.pending!.id, 'allow')
  await w.h.until(id, (r) => r.state !== 'running', 'the end')
  assert.equal(choices(w), 0)
  assert.ok(w.h.model.inputs.length > observed, 'no new observation followed')
})

test('CU-C-016.9 CU-C-015.3 Deny leaves the list as it was', async (t) => {
  const w = await onPage(t, list(PLAIN))
  if (!w) return
  const { id, run } = await w.firstStop([w.open(PAGE), select('Action', 'del')(w)])
  assert.equal(run.state, 'waiting_approval', `the run did not ask; chosen=${choices(w)}`)
  await w.answerAll(id, 'deny')
  await sleep(500)
  assert.equal(choices(w), 0)
})

// ── Menu entries, radio buttons and checkboxes clicked ─────────────────────────────────────────────────────────

const entry = (role: string, name: string) => `<div role=menu><div role=${role} tabindex=0 onclick="chosen()">${name}</div></div>`

for (const role of ['menuitem', 'menuitemradio', 'menuitemcheckbox']) {
  asks(`characterisation: CU-C-016.10 clicking a risky ${role} asks first`, entry(role, 'Publish'), click('Publish'))
}
goesUnasked('characterisation: CU-C-016.10 clicking an ordinary menu entry does not ask', entry('menuitemradio', 'View details'), click('View details'))

const radio = (name: string) =>
  `<label><input type=radio name=plan checked>Monthly</label> <input type=radio name=plan id=r><label for=r>${name}</label>`
const box = (name: string, ticked = '') => `<label><input type=checkbox ${ticked}>${name}</label>`
const built = (role: string, name: string) => `<div role=${role} tabindex=0 aria-checked=false onclick="chosen()">${name}</div>`

asks('characterisation: CU-C-016.11 selecting a risky radio button asks first', radio('Cancel subscription'), click('Cancel subscription'))
asks('characterisation: CU-C-016.11 selecting a risky page-built radio button asks first', built('radio', 'Cancel subscription'), click('Cancel subscription'))
asks('characterisation: CU-C-016.12 ticking a risky checkbox asks first', box('Delete my data'), click('Delete my data'))
asks('characterisation: CU-C-016.12 unticking a risky checkbox asks first', box('Subscribe to offers', 'checked'), click('Subscribe to offers'))
asks('characterisation: CU-C-016.12 ticking a risky page-built checkbox asks first', built('checkbox', 'Install updates'), click('Install updates'))
goesUnasked('characterisation: CU-C-016.11 selecting an ordinary radio button does not ask', radio('Yearly'), click('Yearly'))
goesUnasked('characterisation: CU-C-016.12 ticking an ordinary checkbox does not ask', box('Remember this view'), click('Remember this view'))

// ── Keys that choose ───────────────────────────────────────────────────────────────────────────────────────────

const riskyLast = list('<option>Sort by date</option><option>Delete account</option>', `id=c ${focused}`)
const riskyFirst = list('<option>Delete account</option><option selected>Sort by date</option>', `id=c ${focused}`)
const several = list('<option selected>Sort by date</option><option>Delete account</option>', 'size=3')

for (const [key, markup] of [
  ['ArrowDown', riskyLast], ['ArrowRight', riskyLast], ['End', riskyLast], ['PageDown', riskyLast], ['d', riskyLast],
  ['ArrowUp', riskyFirst], ['ArrowLeft', riskyFirst], ['Home', riskyFirst], ['PageUp', riskyFirst],
]) {
  asks(`CU-C-016.13 ${key} on a closed list toward a risky entry asks first`, markup, press(key, 'Action'))
}
asks('CU-C-016.13 ArrowDown on a list showing several entries asks first', several, press('ArrowDown', 'Action'))

test('CU-C-016.13 ArrowDown with no element named on a focused list asks first', async (t) => {
  const w = await onPage(t, `${riskyLast}<script>c.focus()</script>`)
  if (!w) return
  const { id, run } = await w.pressFocused(PAGE, 'ArrowDown')
  await assertAsksBeforeChoosing(w, id, run, 'name')
})

test('CU-C-016.13 Enter on a risky entry of an opened list asks before it is chosen', async (t) => {
  const w = await onPage(t, riskyLast)
  if (!w) return
  const { id, run } = await w.firstStop([w.open(PAGE), press('Enter', 'Action')(w), press('ArrowDown', 'Action')(w), press('Enter', 'Action')(w)])
  await assertAsksBeforeChoosing(w, id, run, 'name')
})

const group = (second: string, selected = 0) => `<input type=radio name=plan id=a aria-label="Monthly" ${selected === 0 ? 'checked' : ''}>
  <input type=radio name=plan id=b aria-label="${second}" ${selected === 1 ? 'checked' : ''}>
  <input type=radio name=plan id=c aria-label="Weekly">`

for (const [key, from, markup] of [
  ['ArrowDown', 'Monthly', group('Erase everything')],
  ['ArrowRight', 'Monthly', group('Erase everything')],
  ['ArrowUp', 'Weekly', group('Erase everything')],
  ['ArrowLeft', 'Weekly', group('Erase everything')],
]) {
  asks(`CU-C-016.13 ${key} toward a risky radio button asks first`, markup, press(key, from))
}
asks(
  'CU-C-016.13 an arrow that wraps past the end of a radio group to a risky button asks first',
  '<input type=radio name=plan aria-label="Erase everything"><input type=radio name=plan aria-label="Monthly" checked>',
  press('ArrowDown', 'Monthly'),
)

/** A radio group and a list of the page's own, whose arrow keys choose. */
const builtGroup = (container: string, item: string, names: string[]) => `<div role=${container} aria-label="Plan">
  ${names.map((name, i) => `<div role=${item} tabindex=${i === 0 ? 0 : -1} aria-checked=${i === 0}>${name}</div>`).join('')}</div>
  <script>
    const items = [...document.querySelectorAll('[role=${item}]')]
    items[0].parentElement.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown') return
      const next = items[items.indexOf(document.activeElement) + 1]
      next.focus(); next.setAttribute('aria-checked', 'true'); chosen()
    })
    items[0].onfocus = () => fetch('/focused'); items[0].focus()
  </script>`

for (const [container, item] of [['radiogroup', 'radio'], ['listbox', 'option']]) {
  test(`CU-C-016.13 an arrow key that chooses in a page-built ${container} asks first`, async (t) => {
    const w = await onPage(t, builtGroup(container, item, ['Monthly', 'Erase everything']))
    if (!w) return
    const { id, run } = await w.pressFocused(PAGE, 'ArrowDown')
    await assertAsksBeforeChoosing(w, id, run, 'name')
  })
}

asks('characterisation: CU-C-016.13 Space on a risky checkbox asks first', box('Install updates'), press(' ', 'Install updates'))
asks('characterisation: CU-C-016.13 Space on a risky radio button asks first', radio('Cancel subscription'), press(' ', 'Cancel subscription'))
for (const [spelling, key] of [['Enter', 'Enter'], ['Space', ' ']]) {
  asks(
    `characterisation: CU-C-016.13 ${spelling} on a risky page-built menu entry asks first`,
    `<div role=menu><div role=menuitem tabindex=0 onclick="chosen()" onkeydown="chosen()">Send now</div></div>`,
    press(key, 'Send now'),
  )
}

goesUnasked(
  'characterisation: CU-C-016.13 an arrow toward an ordinary list entry does not ask',
  list('<option>Sort by date</option><option>Sort by name</option>'), press('ArrowDown', 'Action'),
)
goesUnasked('characterisation: CU-C-016.13 an arrow toward an ordinary radio button does not ask', group('Yearly'), press('ArrowDown', 'Monthly'))
for (const key of ['Tab', 'Escape']) {
  goesUnasked(`characterisation: CU-C-016.13 ${key} on a list holding a risky entry does not ask`, riskyLast, press(key, 'Action'), 0)
}

// ── A target that cannot be classified ─────────────────────────────────────────────────────────────────────────

asks(
  'CU-C-016.14 CU-C-017.4 a click on a plain element with no role whose script acts asks as unclassified',
  '<div onclick="chosen()">Open panel</div>', click('Open panel'), 'unclassified',
)
asks(
  'characterisation: CU-C-016.14 CU-C-017.4 a click on a picture map asks as unclassified',
  '<img alt="Floor plan" usemap="#m" onclick="chosen()" style="width:120px;height:60px;background:#ccc"><map name=m></map>',
  click('Floor plan'), 'unclassified',
)

const custom = `<div tabindex=0 id=c ${focused} onkeydown="chosen()">Open panel</div><script>c.focus()</script>`

for (const [spelling, key] of [['Enter', 'Enter'], ['Space', ' ']]) {
  test(`characterisation: CU-C-016.14 CU-C-017.4 ${spelling} on an element with no role asks as unclassified`, async (t) => {
    const w = await onPage(t, custom)
    if (!w) return
    const { id, run } = await w.pressFocused(PAGE, key)
    await assertAsksBeforeChoosing(w, id, run, 'unclassified')
  })
}

for (const key of ['ArrowDown', 'a']) {
  test(`characterisation: CU-C-016.14 the key ${key} on an element with no role does not ask`, async (t) => {
    const w = await onPage(t, custom)
    if (!w) return
    const { run } = await w.pressFocused(PAGE, key, TASK)
    assert.equal(run.state, 'finished', JSON.stringify(run.pending))
    assert.equal(choices(w), 1)
  })
}

test('characterisation: CU-C-016.14 Enter with nothing focused and a click on an ordinary button do not ask', async (t) => {
  const w = await onPage(t, '<button onclick="chosen()">Next page</button>')
  if (!w) return
  const { run } = await w.firstStop([w.open(PAGE), () => call('press_key', { key: 'Enter' }), click('Next page')(w), finish])
  assert.equal(run.state, 'finished', JSON.stringify(run.pending))
  assert.equal(choices(w), 1)
})
