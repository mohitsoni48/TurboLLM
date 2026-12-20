import { test, expect } from '@playwright/test'
import { mockLoadRefused, mockModelsList, modelEntry } from './fixtures/models-mocks'

// Models → Library in a real browser: the list the daemon returns is what the page shows, and a load
// the daemon refuses is reported in its own words. The Vitest suites for ModelsScreen mock the query
// and loader modules, so the path from HTTP response to rendered row (and from refusal to toast) is
// only exercised here. Only GET /api/v1/models and POST /api/v1/engine/start are mocked; the rest
// of the page talks to the daemon the e2e job runs.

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
})
