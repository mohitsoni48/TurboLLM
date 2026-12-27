// What the chat-shaped Computer screen keeps on screen, measured in the built app. No port is opened.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Page } from 'puppeteer-core'
import { appNotBuilt, NARROW, openComputerScreen, WIDE } from '../test-support/tests/computer-app'

const LONG = 'A long line of words that wraps on any screen. '.repeat(60)
const steps = Array.from({ length: 50 }, (_, i) => ({
  n: i + 1, action: 'click', target: `Target ${i + 1}`, result: 'done', reason: 'Because',
}))
const summary = { model: 'Fixture Model', startedAt: 0, endedAt: null, reason: null, answer: null, pending: null }
const live = { ...summary, id: 'live', task: `Live task. ${LONG}`, state: 'running', steps }
const past = { ...summary, id: 'old', task: `Older task. ${LONG}`, state: 'failed', reason: 'step-limit', answer: LONG, steps }
const waiting = {
  ...live, state: 'waiting_approval',
  pending: { id: 'q1', kind: 'approval', site: 'https://shop.example/', target: 'Place order', risks: ['name'] },
}

function daemon(activeRun: object | null, runs: { id: string }[]): Record<string, unknown> {
  return {
    '/api/v1/settings': { experimental: { computer: true } },
    '/api/v1/computer': { offered: true, startAvailable: true, texts: [], browser: { id: 'chrome' }, activeRun },
    '/api/v1/computer/runs': { runs },
    ...Object.fromEntries(runs.map((run) => [`/api/v1/computer/runs/${run.id}`, run])),
  }
}

const id = (name: string) => `[data-testid="${name}"]`
const get = async (page: Page, name: string) => (await page.waitForSelector(id(name), { timeout: 5_000 }))!

async function onScreen(page: Page, name: string): Promise<boolean> {
  const control = await page.$(id(name))
  return !!control && control.isIntersectingViewport({ threshold: 1 })
}

/** Scrolls everything that scrolls, the page included, to this fraction of the way down. */
async function scrollTo(page: Page, fraction: number): Promise<void> {
  // Evaluated in the page, so written as text: the daemon is compiled without the DOM types.
  await page.evaluate(`for (const n of [document.scrollingElement, ...document.querySelectorAll('*')]) {
    if (n.scrollHeight > n.clientHeight) n.scrollTop = (n.scrollHeight - n.clientHeight) * ${fraction}
  }`)
  await sleep(100)
}

async function assertStaysOnScreen(page: Page, names: string[], where: string): Promise<void> {
  for (const fraction of [0, 0.5, 1]) {
    await scrollTo(page, fraction)
    for (const name of names) assert.ok(await onScreen(page, name), `${where}: ${name} is off screen at ${fraction}`)
  }
}

/** Opens the older run from the list, which a narrow screen has behind the "Open runs" button. */
async function showPast(page: Page, narrow: boolean): Promise<void> {
  if (narrow) await (await get(page, 'computer-runs-open')).click()
  await sleep(400)
  await page.locator(`${id('computer-history-item')}[data-run="old"] ::-p-text(Older task)`).setTimeout(5_000).click()
  await page.waitForFunction(`document.querySelector('${id('computer-run')}')?.textContent.includes('Older task')`, { timeout: 5_000 })
}

for (const [screen, viewport] of [['a wide screen', WIDE], ['a narrow screen', NARROW]] as const) {
  const narrow = viewport === NARROW

  test(`CU-C-031.2 on ${screen} the task box stays on screen however long an ended run is`, { skip: appNotBuilt }, async (t) => {
    const page = await openComputerScreen(t, viewport, daemon(null, [past]))
    if (!page) return
    await get(page, 'computer-run')
    await assertStaysOnScreen(page, ['computer-task', 'computer-start'], screen)
  })

  test(`CU-C-024.6 on ${screen} Stop stays on screen however far an active or a past run is scrolled`, { skip: appNotBuilt }, async (t) => {
    const page = await openComputerScreen(t, viewport, daemon(live, [live, past]))
    if (!page) return
    await get(page, 'computer-run')
    await assertStaysOnScreen(page, ['computer-stop'], `${screen}, active run`)
    await showPast(page, narrow)
    await assertStaysOnScreen(page, ['computer-stop'], `${screen}, past run`)
  })

  test(`CU-C-031.2 on ${screen} the run's controls stay on screen in place of the task box`, { skip: appNotBuilt }, async (t) => {
    const page = await openComputerScreen(t, viewport, daemon(live, [live]))
    if (!page) return
    await get(page, 'computer-run')
    await assertStaysOnScreen(page, ['computer-composer'], screen)
  })

  test(`CU-C-015.6 on ${screen} Deny is shown before Allow`, { skip: appNotBuilt }, async (t) => {
    const page = await openComputerScreen(t, viewport, daemon(waiting, [waiting]))
    if (!page) return
    const deny = (await (await get(page, 'computer-deny')).boundingBox())!
    const allow = (await (await get(page, 'computer-allow')).boundingBox())!
    assert.ok(deny.y < allow.y || (deny.y === allow.y && deny.x < allow.x), JSON.stringify({ deny, allow }))
  })
}

test('CU-C-002.4 on a narrow screen the past runs are opened with a button named Open runs', { skip: appNotBuilt }, async (t) => {
  const page = await openComputerScreen(t, NARROW, daemon(null, [{ ...past, id: 'new', task: 'Newer task' } as typeof past, past]))
  if (!page) return
  await get(page, 'computer-run')
  const offered = async () => {
    const row = await page.$(`${id('computer-history-item')}[data-run="old"]`)
    return !!row && (await row.isVisible()) && row.isIntersectingViewport({ threshold: 1 })
  }
  assert.equal(await offered(), false, 'the list is on screen before the button is pressed')
  await page.locator('::-p-aria([name="Open runs"][role="button"])').setTimeout(5_000).click()
  await sleep(500)
  assert.equal(await offered(), true, 'the list is not on screen after the button')
  await showPast(page, false)
})
