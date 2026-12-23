// Saved pictures of a page that works against the covering of its sensitive fields. Two runs that differ only in the
// value typed must save the same pictures: then the value shows in none of them. Saving no picture passes too.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { call } from '../test-support/tests/computer-fakes'
import { takeFixtureTurn } from '../test-support/tests/computer-browsers'
import { pageWorld, type World } from '../test-support/tests/computer-world'

await takeFixtureTurn()

const PAGE = 'http://localhost:6997/form'
const CARD = '<label>Card number <input style="width:200px"></label>'
const PROMO = '<label>Promo code <input style="width:200px"></label>'
const withScript = (field: string, script: string) => `${field}<script>${script}</script>`

/** The pictures saved from the typing on, for one run that types `value`. */
async function picturesAfterTyping(w: World, value: string): Promise<string[]> {
  const { id } = await w.firstStop([w.open(PAGE), () => call('type', { ref: w.field(), text: value }), call('wait')])
  const run = await w.answerAll(id, 'allow')
  assert.equal(run.steps[1]?.result, 'done', `the value was not typed, so no picture could show it: ${JSON.stringify(run.steps)}`)
  const pictures: string[] = []
  for (const step of run.steps.slice(1)) {
    if (!step.picture) continue
    const picture = await w.h.send('GET', `/api/v1/computer/runs/${id}/pictures/${step.picture}`)
    assert.equal(picture.status, 200)
    pictures.push(picture.text)
  }
  return pictures
}

async function assertSamePictures(w: World): Promise<void> {
  const first = await picturesAfterTyping(w, '11111111')
  const second = await picturesAfterTyping(w, '99999999')
  assert.equal(first.length, second.length)
  assert.ok(first.every((picture, i) => picture === second[i]), 'the pictures differ, so the typed value shows in them')
}

const ATTACKS: [string, string][] = [
  ['redefines getAttribute and labels', `Element.prototype.getAttribute = () => null
    Object.defineProperty(HTMLInputElement.prototype, 'labels', { get: () => [] })`],
  ['redefines querySelectorAll', `Document.prototype.querySelectorAll = () => []
    Element.prototype.querySelectorAll = () => []`],
  ['redefines innerText', `Object.defineProperty(HTMLElement.prototype, 'innerText', { get: () => '' })`],
  ['redefines setProperty', `CSSStyleDeclaration.prototype.setProperty = () => {}`],
  ['redefines the array methods', `Array.prototype.map = function () { return [] }
    Array.prototype.flatMap = function () { return [] }`],
  ['takes the covering style off again', `new MutationObserver(() => {
    const input = document.querySelector('input')
    if (input.style.visibility) input.removeAttribute('style')
  }).observe(document.body, { subtree: true, attributes: true })`],
  ['swaps the covered field for a copy of it', `new MutationObserver(() => {
    const input = document.querySelector('input')
    if (!input.style.visibility || !input.value) return
    const copy = input.cloneNode()
    copy.removeAttribute('style')
    copy.style.width = '200px'
    copy.value = input.value
    input.replaceWith(copy)
  }).observe(document.body, { subtree: true, attributes: true })`],
]

for (const [what, attack] of ATTACKS) {
  test(`CU-C-028.3 a card field stays out of saved pictures when the page ${what}`, async (t) => {
    const w = await pageWorld(t)
    if (!w) return
    w.fixtures.routes['/form'] = withScript(CARD, attack)
    await assertSamePictures(w)
  })
}

test('CU-C-028.3 a card field in a frame that redefines querySelectorAll stays out of saved pictures', async (t) => {
  const w = await pageWorld(t)
  if (!w) return
  w.fixtures.routes['/form'] = '<iframe src="/frame" style="width:400px;height:100px"></iframe>'
  w.fixtures.routes['/frame'] = withScript(CARD, `Document.prototype.querySelectorAll = () => []
    Element.prototype.querySelectorAll = () => []`)
  await assertSamePictures(w)
})

for (const [hiding, markup] of [
  ['its placeholder is behind a title', '<input title="Required" placeholder="Card number" style="width:200px">'],
  ['its label is behind a long explanation', `<label>${'Read this first. '.repeat(14)}Card number <input></label>`],
] as const) {
  test(`CU-C-028.3 a card field stays out of saved pictures when ${hiding}`, async (t) => {
    const w = await pageWorld(t)
    if (!w) return
    w.fixtures.routes['/form'] = markup
    await assertSamePictures(w)
  })
}

test('characterisation: CU-C-028.3 an ordinary field does show what was typed in saved pictures', async (t) => {
  const w = await pageWorld(t)
  if (!w) return
  w.fixtures.routes['/form'] = PROMO
  const first = await picturesAfterTyping(w, '11111111')
  const second = await picturesAfterTyping(w, '99999999')
  assert.ok(first.length > 0)
  assert.notDeepEqual(first, second)
})
