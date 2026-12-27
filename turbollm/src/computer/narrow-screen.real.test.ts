// The built web app in an installed Chrome at phone width, over a stand-in for the daemon.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appNotBuilt, NARROW, openComputerScreen } from '../test-support/tests/computer-app'

const run = {
  id: 'r1', task: 'Read the news on a site with a very long name and several words', model: 'Fixture Model',
  state: 'waiting_approval', startedAt: 0, endedAt: null, reason: null, answer: null,
  steps: [{ n: 1, action: 'open_url', target: `https://example.org/${'long-path-segment-'.repeat(12)}`, result: 'done', reason: 'Look' }],
  pending: {
    id: 'q1', kind: 'approval', site: `https://shop.example/${'x'.repeat(200)}`, target: 'Place order', risks: ['name'],
  },
}

const API: Record<string, unknown> = {
  '/api/v1/settings': { experimental: { computer: true } },
  '/api/v1/computer': { offered: true, startAvailable: true, texts: [], browser: { id: 'chrome' }, activeRun: run },
  '/api/v1/computer/runs': { runs: [run] },
  '/api/v1/computer/runs/r1': run,
}

test('CU-C-030.4 on a narrow screen the tab needs no horizontal scrolling and Stop and Allow are in view', { skip: appNotBuilt }, async (t) => {
  const page = await openComputerScreen(t, NARROW, API)
  if (!page) return
  for (const id of ['computer-stop', 'computer-allow']) {
    const control = await page.waitForSelector(`[data-testid="${id}"]`, { timeout: 15_000 })
    assert.ok(await control!.isIntersectingViewport({ threshold: 1 }), `${id} is not fully in view`)
  }
  // Evaluated in the page, so written as text: the daemon is compiled without the DOM types.
  const overflowing = await page.evaluate(`[...document.querySelectorAll('[data-testid^="computer-"]')]
    .filter((n) => n.getBoundingClientRect().right > innerWidth + 1).map((n) => n.getAttribute('data-testid'))`)
  assert.deepEqual(overflowing, [])
  assert.ok(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'the page scrolls sideways')
})
