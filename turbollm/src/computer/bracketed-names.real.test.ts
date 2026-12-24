// A risky action whose element is named in square brackets, as the outline shows it, on real pages. Windows only.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { call, type ModelReply } from '../test-support/tests/computer-fakes'
import { takeFixtureTurn } from '../test-support/tests/computer-browsers'
import { pageWorld, type World } from '../test-support/tests/computer-world'

await takeFixtureTurn()

const PAGE = 'http://localhost:6997/page'
const fired = `fetch('/fired')`

interface Risky {
  title: string
  markup: string
  reply: (w: World) => ModelReply
  target: RegExp
  risk: string
}

const RISKY: Risky[] = [
  {
    title: 'a click on a risky button',
    markup: `<button onclick="${fired}">Delete account</button>`,
    reply: (w) => call('click', { ref: `[${w.named('Delete account')}]` }),
    target: /Delete account/, risk: 'name',
  },
  {
    title: 'typing into a sensitive field',
    markup: `<input type=password aria-label="Password" oninput="if (this.value === 'pw') ${fired}">`,
    reply: (w) => call('type', { ref: `[${w.field()}]`, text: 'pw' }),
    target: /Password/, risk: 'sensitive-field',
  },
  {
    title: 'choosing a risky list entry',
    markup: `<select aria-label="Action" onchange="${fired}"><option>Sort by date</option><option>Delete account</option></select>`,
    reply: (w) => call('select', { ref: `[${w.named('Action')}]`, value: 'Delete account' }),
    target: /Action|Delete account/, risk: 'name',
  },
  {
    title: 'Enter on a risky button',
    markup: `<button onclick="${fired}">Delete account</button>`,
    reply: (w) => call('press_key', { key: 'Enter', ref: `[${w.named('Delete account')}]` }),
    target: /Delete account/, risk: 'name',
  },
]

for (const { title, markup, reply, target, risk } of RISKY) {
  for (const answer of ['deny', 'allow'] as const) {
    test(`CU-C-008.4 ${title}, named in brackets, asks before anything is performed (${answer})`, async (t) => {
      const w = await pageWorld(t)
      if (!w) return
      w.fixtures.routes['/page'] = markup
      const { id, run } = await w.firstStop([w.open(PAGE), () => reply(w)])
      await sleep(300)
      assert.equal(w.fixtures.hit('/fired').length, 0, 'performed before an answer')
      assert.equal(run.state, 'waiting_approval', `the run did not ask: ${JSON.stringify(run.steps)}`)
      assert.match(run.pending?.target ?? '', target)
      assert.ok(run.pending?.risks?.includes(risk as never), JSON.stringify(run.pending))
      await w.answerAll(id, answer)
      await sleep(500)
      assert.equal(w.fixtures.hit('/fired').length, answer === 'allow' ? 1 : 0)
    })
  }
}
