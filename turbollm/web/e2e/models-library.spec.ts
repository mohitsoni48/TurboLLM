import { test, expect } from '@playwright/test'
import type { ModelsList } from '@contract/models'
import type { Status } from '@contract/status'
import { mockLoadRefused, mockModelLoad, mockModelsList, modelEntry, RUNNING_SCAN_AT } from './fixtures/models-mocks'

// Models → Library in a real browser: the list the daemon returns is what the page shows, a load
// the daemon refuses is reported in its own words, and a load that succeeds takes its row from Load to
// Eject. The Vitest suites for ModelsScreen mock the query and loader modules, so the path from HTTP
// response to rendered row (and from refusal to toast) is only exercised here. Only GET /api/v1/models
// and POST /api/v1/engine/start are mocked, plus the status and the events stream for the load that
// succeeds; the rest of the page talks to the daemon the e2e job runs.

const LLAMA = modelEntry({ key: 'llama-3.1-8b-instruct-q4', name: 'Llama 3.1 8B Instruct' })
const QWEN = modelEntry({ key: 'qwen3-8b-q8', name: 'Qwen3 8B', quant: 'Q8_0', sizeBytes: 8_710_000_000, sizeLabel: '8.1 GB' })

test.describe('Models library', () => {
  test('lists the models the daemon returns, and the search box narrows the list', async ({ page }) => {
    await mockModelsList(page, [LLAMA, QWEN])
    await page.goto('/models')

    await expect(page.getByText(LLAMA.name, { exact: true })).toBeVisible()
    await expect(page.getByText(QWEN.name, { exact: true })).toBeVisible()
    await expect(page.getByText('Q8_0', { exact: true })).toBeVisible()

    await page.getByRole('textbox', { name: 'Search models' }).fill('qwen')

    await expect(page.getByText(QWEN.name, { exact: true })).toBeVisible()
    await expect(page.getByText(LLAMA.name, { exact: true })).toBeHidden()
  })

  test('a load the daemon refuses shows the daemon\'s own message, and Load is offered again', async ({ page }) => {
    // The daemon's refusal for an unreadable file (services/engine-lifecycle.ts), word for word.
    const refusal = 'This model is incomplete or unreadable.'
    await mockModelsList(page, [LLAMA])
    await mockLoadRefused(page, 409, 'model_not_loadable', refusal)
    await page.goto('/models')

    const load = page.getByRole('button', { name: 'Load', exact: true })
    const start = page.waitForRequest((r) => r.url().endsWith('/api/v1/engine/start') && r.method() === 'POST')
    await load.click()
    expect((await start).postDataJSON()).toMatchObject({ modelKey: LLAMA.key })

    await expect(page.getByText(`Could not load model: ${refusal}`)).toBeVisible()
    await expect(load).toBeEnabled()
  })

  test('a load that succeeds ends with Eject on the row, and Load is gone', async ({ page }) => {
    const load = await mockModelLoad(page, LLAMA)
    await page.goto('/models')
    await load.listening

    // What the row shows while the engine starts is not checked here, so the end state is read only once the
    // page knows the model runs, from the status and from the list read that comes with it.
    const running = page.waitForResponse(async (r) =>
      r.url().endsWith('/api/v1/status') && ((await r.json()) as Status).engine.state === 'running')
    const runningList = page.waitForResponse(async (r) =>
      r.url().endsWith('/api/v1/models') && ((await r.json()) as ModelsList).lastScanAt === RUNNING_SCAN_AT)
    await page.getByRole('button', { name: 'Load', exact: true }).click()
    await load.finish()
    await Promise.all([running, runningList])

    await expect(page.getByRole('button', { name: 'Eject', exact: true })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Load', exact: true })).toBeHidden()
  })
})
