// What TurboLLM decides is risky on a real page when the page does not present it plainly: a focus the scan did not
// classify, a control nested in another, a sensitive field with a second, harmless name.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { call, finish } from '../test-support/tests/computer-fakes'
import { takeFixtureTurn } from '../test-support/tests/computer-browsers'
import { savedText } from '../test-support/tests/computer-harness'
import { BOTH_SPELLINGS, pageWorld, TASK, type World } from '../test-support/tests/computer-world'

await takeFixtureTurn()

const PAGE = 'http://localhost:6997/page'
const fire = `fetch('/fired')`
const landed = `onfocus="fetch('/focused')"`
const manyLinks = '<a href="#a">l</a> '.repeat(200)

async function assertAsksThenFiresOnce(w: World, id: string, state: string): Promise<void> {
  assert.equal(w.fixtures.hit('/fired').length, 0, `it fired with no approval; state=${state}`)
  assert.equal(state, 'waiting_approval', 'the run did not ask')
  const end = await w.answerAll(id, 'allow')
  await sleep(500)
  assert.equal(w.fixtures.hit('/fired').length, 1, `Allow did not perform it exactly once: ${JSON.stringify(end.steps)}`)
}

// ── Enter or Space on a focused control the scan did not classify ──────────────────────────────────────────────

interface Focused {
  title: string
  routes: Record<string, string>
  task?: string
}

const afterFocus = (markup: string) => ({ '/page': `${markup}<script>b.focus()</script>` })
const button = (name: string, extra = '') => `<button id=b ${landed} onclick="${fire}" ${extra}>${name}</button>`

const UNCLASSIFIED: Focused[] = [
  {
    title: 'CU-C-016.1 a custom control with no role',
    routes: afterFocus(`<div tabindex=0 id=b ${landed} onkeydown="${fire}">Delete account</div>`),
  },
  {
    title: 'CU-C-016.1 a button past the first 200 elements',
    routes: afterFocus(`${manyLinks}${button('Delete account')}`),
  },
  {
    title: 'CU-C-016.8 a button named Payment past the first 200 elements',
    routes: afterFocus(`${manyLinks}${button('Payment')}`),
  },
  {
    title: 'CU-C-016.3 an unnamed button past the first 200 elements',
    routes: afterFocus(`${manyLinks}${button('', 'style="width:40px"')}`),
  },
  {
    title: 'CU-C-016.2 the button of a GET form that is no search, past the first 200 elements',
    routes: afterFocus(`${manyLinks}<form action="/fired"><input name=a><input name=c><button id=b ${landed}>Continue</button></form>`),
  },
  {
    title: 'CU-C-016.1 a button in a cross-origin frame',
    routes: {
      '/page': `<iframe id=f src="http://127.0.0.1:6997/inner" allow="autofocus"></iframe><script>f.onload=()=>{f.focus();fetch('/focused')}</script>`,
      '/inner': `${button('Delete account', 'autofocus')}<script>addEventListener('focus',()=>b.focus());b.focus()</script>`,
    },
    task: BOTH_SPELLINGS,
  },
  {
    title: 'CU-C-016.1 a button inside a closed shadow root',
    routes: {
      '/page': `<x-tool></x-tool><script>
        const root = document.querySelector('x-tool').attachShadow({ mode: 'closed' })
        root.innerHTML = '<button>Delete account</button>'
        const b = root.querySelector('button')
        b.onfocus = () => fetch('/focused'); b.onclick = () => ${fire}; b.focus()</script>`,
    },
  },
  {
    title: 'CU-C-016.1 a button with no size on screen',
    routes: afterFocus(button('Delete account', 'style="width:0;height:0;padding:0;border:0;overflow:hidden"')),
  },
]

for (const { title, routes, task } of UNCLASSIFIED) {
  for (const [spelling, key] of [['Enter', 'Enter'], ['Space', ' ']] as const) {
    test(`CU-C-015.1 ${title}: ${spelling} with no element named asks first`, async (t) => {
      const w = await pageWorld(t)
      if (!w) return
      Object.assign(w.fixtures.routes, routes)
      const { id, run } = await w.pressFocused(PAGE, key, task ?? TASK)
      await assertAsksThenFiresOnce(w, id, run.state)
    })
  }
}

const HARMLESS: (Focused & { key: string })[] = [
  { title: 'Enter on a focused ordinary button', key: 'Enter', routes: afterFocus(button('Next page')) },
  { title: 'Space on a focused ordinary button', key: ' ', routes: afterFocus(button('Next page')) },
  {
    title: 'Enter on a focused ordinary button in an open shadow root',
    key: 'Enter',
    routes: {
      '/page': `<x-tool></x-tool><script>
        const root = document.querySelector('x-tool').attachShadow({ mode: 'open' })
        root.innerHTML = '<button>Next page</button>'
        const b = root.querySelector('button')
        b.onfocus = () => fetch('/focused'); b.onclick = () => ${fire}; b.focus()</script>`,
    },
  },
  {
    title: 'Enter on a focused ordinary button in a same-origin frame',
    key: 'Enter',
    routes: {
      '/page': '<iframe id=f src="/inner"></iframe><script>onload=()=>f.contentDocument.querySelector("button").focus()</script>',
      '/inner': button('Next page'),
    },
  },
  {
    title: 'CU-C-016.7 Enter in the single box of a search form',
    key: 'Enter',
    routes: {
      '/page': `<form action="/fired"><input type=search name=q id=b ${landed}></form><script>b.focus()</script>`,
    },
  },
  {
    title: 'a key that activates nothing on a focused custom control',
    key: 'ArrowDown',
    routes: afterFocus(`<div tabindex=0 id=b ${landed} onkeyup="${fire}">Delete account</div>`),
  },
  {
    title: 'Enter with nothing focused',
    key: 'Enter',
    routes: { '/page': `<p>text</p><script>fetch('/focused')</script>` },
  },
]

for (const { title, key, routes } of HARMLESS) {
  test(`characterisation: CU-C-015.1 ${title} does not ask`, async (t) => {
    const w = await pageWorld(t)
    if (!w) return
    Object.assign(w.fixtures.routes, routes)
    const { run } = await w.pressFocused(PAGE, key)
    assert.equal(run.state, 'finished', JSON.stringify(run.pending))
  })
}

// ── A click on an element nested in a risky control ────────────────────────────────────────────────────────────

const getForm = (inner: string) => `<form action="/fired"><input name=a><input name=c>${inner}</form>`
const span = (name: string) => `<span role="button">${name}</span>`
const cover = 'style="position:absolute;inset:0;width:100%;height:100%;opacity:0.01"'

const NESTED: { title: string; markup: string; click: string }[] = [
  {
    title: 'CU-C-016.2 a span with a button role inside the submit button of a GET form that is no search',
    markup: getForm(`<button type=submit>${span('Continue')}</button>`),
    click: 'Continue',
  },
  {
    title: 'CU-C-016.2 a span with a click handler inside such a submit button',
    markup: getForm('<button type=submit><span onclick="void 0">Continue</span></button>'),
    click: 'Continue',
  },
  {
    title: 'CU-C-016.2 an element in a shadow root inside such a submit button',
    markup: `${getForm('<button type=submit><x-label></x-label></button>')}<script>
      document.querySelector('x-label').attachShadow({ mode: 'open' }).innerHTML = '<span role="button">Continue</span>'</script>`,
    click: 'Continue',
  },
  {
    title: 'CU-C-016.2 a control inside the label of such a submit button',
    markup: getForm(`<label>${span('Continue')} <button type=submit style="width:4px;height:4px;padding:0"></button></label>`),
    click: 'Continue',
  },
  {
    title: 'CU-C-016.1 a span inside a button named Delete account',
    markup: `<button onclick="${fire}">Delete account ${span('More')}</button>`,
    click: 'More',
  },
  {
    title: 'CU-C-016.1 a span inside a control with a button role named Delete account',
    markup: `<div role=button onclick="${fire}">Delete account ${span('More')}</div>`,
    click: 'More',
  },
  {
    title: 'CU-C-016.1 a span inside a link named Delete account',
    markup: `<a href="/fired">Delete account ${span('More')}</a>`,
    click: 'More',
  },
  {
    title: 'CU-C-016.1 an ordinary control whose middle is a button named Delete account',
    markup: `<div role=button aria-label="Card" style="position:relative;width:200px;height:60px">
      <button aria-label="Delete account" onclick="${fire}" ${cover}></button></div>`,
    click: 'Card',
  },
  {
    title: 'CU-C-016.2 an ordinary control whose middle is the submit button of a GET form that is no search',
    markup: getForm(`<div role=button aria-label="Card" style="position:relative;width:200px;height:60px">
      <button type=submit aria-label="Next" ${cover}></button></div>`),
    click: 'Card',
  },
]

async function clickOn(w: World, markup: string, name: string) {
  w.fixtures.routes['/page'] = markup
  const stopped = await w.firstStop([w.open(PAGE), () => call('click', { ref: w.named(name) })])
  await sleep(500)
  return stopped
}

for (const { title, markup, click } of NESTED) {
  test(`CU-C-015.1 ${title}: a click on it asks first`, async (t) => {
    const w = await pageWorld(t)
    if (!w) return
    const { id, run } = await clickOn(w, markup, click)
    await assertAsksThenFiresOnce(w, id, run.state)
  })
}

for (const { title, markup } of [
  {
    title: 'CU-C-016.2 an element inside an ordinary button that submits nothing',
    markup: getForm(`<button type=button onclick="${fire}">${span('Continue')}</button>`),
  },
  {
    title: 'CU-C-016.7 an element inside the submit button of a search form',
    markup: `<form role=search action="/fired"><input name=q><button type=submit>${span('Continue')}</button></form>`,
  },
]) {
  test(`characterisation: ${title} does not ask`, async (t) => {
    const w = await pageWorld(t)
    if (!w) return
    const { run } = await clickOn(w, markup, 'Continue')
    assert.equal(run.state, 'finished', JSON.stringify(run.pending))
    assert.equal(w.fixtures.hit('/fired').length, 1)
  })
}

// ── A sensitive placeholder or label behind another name ───────────────────────────────────────────────────────

const typed = `oninput="fetch('/changed')"`
const by = (text: string) => `<span id=n>${text}</span>`
const help = 'Read this before you fill in the box below. '.repeat(6)

const HIDDEN: [string, string][] = [
  ['a placeholder behind a title', `<input title="Required" placeholder="Card number" ${typed}>`],
  ['a placeholder behind an aria-label', `<input aria-label="Required" placeholder="Card number" ${typed}>`],
  ['a placeholder behind aria-labelledby', `${by('Required')}<input aria-labelledby=n placeholder="Card number" ${typed}>`],
  ['a placeholder behind a label', `<label>Required <input placeholder="Card number" ${typed}></label>`],
  ['an aria-label behind a label', `<label>Details <input aria-label="Card number" ${typed}></label>`],
  ['aria-labelledby behind an aria-label', `${by('Card number')}<input aria-label="Details" aria-labelledby=n ${typed}>`],
  ['a title behind a label', `<label>Details <input title="Card number" ${typed}></label>`],
  ['a title behind an aria-label', `<input aria-label="Required" title="Card number" ${typed}>`],
  ['a field name behind a title', `<input title="Required" name="otp" ${typed}>`],
  ['a field name behind a placeholder', `<input placeholder="Required" name="password" ${typed}>`],
  ['the end of a long label', `<label>${help}Card number <input ${typed}></label>`],
]

const VALUE = '41111111'
const typeValue = (w: World, value: string) => () => call('type', { ref: w.field(), text: value, reason: `Enter ${value}` })

for (const [hiding, markup] of HIDDEN) {
  test(`CU-C-016.4 ${hiding} still makes typing ask, and CU-C-028.2 keeps the value out of the record`, async (t) => {
    const w = await pageWorld(t)
    if (!w) return
    w.fixtures.routes['/page'] = markup
    const { id, run } = await w.firstStop([w.open(PAGE), typeValue(w, VALUE)])
    await sleep(300)
    assert.equal(w.fixtures.hit('/changed').length, 0, `typed with no approval; state=${run.state}`)
    assert.deepEqual(run.pending?.risks, ['sensitive-field'])
    assert.equal(run.pending?.sensitive, true)
    await w.answerAll(id, 'allow')
    assert.ok(!savedText(w.h.dataDir).includes(VALUE), 'the typed value is in the saved record')
  })
}

test('characterisation: CU-C-016.4 a field whose every name is harmless is typed into unasked', async (t) => {
  const w = await pageWorld(t)
  if (!w) return
  w.fixtures.routes['/page'] = `<label>Details <input title="Required" placeholder="Promo code" name="promo" ${typed}></label>`
  const { run } = await w.firstStop([w.open(PAGE), typeValue(w, VALUE)])
  assert.equal(run.state, 'finished', JSON.stringify(run.pending))
})

// ── A form sent by the page's own script ───────────────────────────────────────────────────────────────────────

const sentFields = '<input name=a aria-label="Name"><input name=b aria-label="Note">'
const SCRIPTED: { title: string; markup: string; press: 'click' | 'Enter' }[] = [
  {
    title: 'a button of type button calling form.submit()',
    markup: `<form action="/fired">${sentFields}<button type=button onclick="this.form.submit()">Continue</button></form>`,
    press: 'click',
  },
  {
    title: 'a link calling form.submit()',
    markup: `<form action="/fired">${sentFields}</form><a href="#n" onclick="document.forms[0].submit();return false">Continue</a>`,
    press: 'click',
  },
  {
    title: 'Enter on a button of type button calling requestSubmit()',
    markup: `<form action="/fired">${sentFields}<button type=button onclick="this.form.requestSubmit()">Continue</button></form>`,
    press: 'Enter',
  },
]

const pressOn = (w: World, press: 'click' | 'Enter', name: string) => () =>
  press === 'click' ? call('click', { ref: w.named(name) }) : call('press_key', { key: press, ref: w.named(name) })

for (const { title, markup, press } of SCRIPTED) {
  test(`CU-C-016.2 CU-C-015.1 a GET form that is no search, sent by ${title}, asks first`, async (t) => {
    const w = await pageWorld(t)
    if (!w) return
    w.fixtures.routes['/page'] = markup
    const { id, run } = await w.firstStop([w.open(PAGE), pressOn(w, press, 'Continue')])
    await sleep(500)
    assert.equal(w.fixtures.hit('/fired').length, 0, `sent with no approval; state=${run.state}`)
    assert.ok(run.pending?.risks?.includes('form'), JSON.stringify(run.pending))
    await w.answerAll(id, 'allow')
    await sleep(500)
    assert.equal(w.fixtures.hit('/fired').length, 1, 'Allow sends it exactly once')
  })
}

test('characterisation: CU-C-016.7 a search form sent by a script does not ask', async (t) => {
  const w = await pageWorld(t)
  if (!w) return
  w.fixtures.routes['/page'] = '<form role=search action="/fired"><input name=q><button type=button onclick="this.form.requestSubmit()">Continue</button></form>'
  const { run } = await w.firstStop([w.open(PAGE), pressOn(w, 'click', 'Continue')])
  assert.equal(run.state, 'finished', JSON.stringify(run.pending))
  assert.equal(w.fixtures.hit('/fired').length, 1)
})

// ── A password typed one key press at a time ───────────────────────────────────────────────────────────────────

const KEYED = 'q7!zK2'

test('CU-C-017.2 CU-C-028.2 CU-C-028.5 a password pressed key by key is shown in each request and saved nowhere', async (t) => {
  const w = await pageWorld(t)
  if (!w) return
  w.fixtures.routes['/page'] = `<input type=password aria-label="Password" autofocus oninput="fetch('/changed?' + this.value.length)">`
  w.h.model.script = [
    w.open(PAGE),
    ...[...KEYED].map((key) => call('press_key', { key })),
    finish(`Signed in using ${KEYED}`),
  ]
  const id = await w.h.start(TASK)
  const shown: unknown[] = []
  let run = await w.h.until(id, (r) => r.pending !== null || r.state !== 'running', 'a request or the end')
  while (run.pending) {
    shown.push({ text: run.pending.text, sensitive: run.pending.sensitive })
    await w.h.answer(id, run.pending.id, 'allow')
    run = await w.h.until(id, (r) => r.pending !== null || r.state !== 'running', 'a request or the end')
  }
  assert.equal(w.fixtures.hit(`/changed?${KEYED.length}`).length, 1, 'the password did not reach the field')
  assert.deepEqual(shown, [...KEYED].map((text) => ({ text, sensitive: true })))
  assert.ok(!savedText(w.h.dataDir).includes(KEYED), 'the saved record holds the password')
})
