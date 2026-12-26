import { test, expect } from '@playwright/test'
import type { Status } from '@contract/status'
import { modelEntry } from './fixtures/models-mocks'

const LLAMA = modelEntry({ key: 'llama-3.1-8b-instruct-q4', name: 'Llama 3.1 8B Instruct' })
const QWEN = modelEntry({ key: 'qwen3-8b-q8', name: 'Qwen3 8B', quant: 'Q8_0', sizeBytes: 8_710_000_000, sizeLabel: '8.1 GB' })

test.describe('Models library without live events', () => {
  for (const holdFirst of [false, true]) {
    test(`shows the newly loaded row without events${holdFirst ? ' with the initial library read still pending' : ''}`, async ({ page }) => {
      let switched = false
      let sawFirst!: () => void
      let releaseFirst!: () => void
      const firstSeen = new Promise<void>((resolve) => { sawFirst = resolve })
      const firstReleased = new Promise<void>((resolve) => { releaseFirst = resolve })
      let first = true
      const status = (): Status => ({
        version: '0.0.0-test',
        engine: { id: 'llama-e2e', name: 'llama.cpp', state: switched ? 'running' : 'stopping' },
        model: switched ? { key: QWEN.key, name: QWEN.name, quant: 'Q8_0', ctx: 8192, vision: false } : null,
        bench: { running: false },
        downloads: { active: 0 },
        telemetryLevel: 'off',
        uptimeSec: 60,
      })
      await page.route('**/api/v1/events', (route) => route.abort())
      await page.route('**/api/v1/status', (route) => route.fulfill({ json: status() }))
      await page.route('**/api/v1/models', async (route) => {
        const loaded = switched
        if (first) {
          first = false
          sawFirst()
          if (holdFirst) await firstReleased
        }
        return route.fulfill({
          json: { models: [LLAMA, { ...QWEN, loaded }], scanning: false, lastScanAt: '2026-07-24T10:00:00.000Z' },
        })
      })
      try {
        const stopped = page.waitForResponse(async (response) => response.url().endsWith('/api/v1/status')
          && (await response.json()).engine.state === 'stopping')
        await page.goto('/models')
        await stopped
        await firstSeen
        if (!holdFirst) await expect(page.getByRole('button', { name: 'Load', exact: true })).toHaveCount(2)

        // From this tab's point of view, the whole new load happened between status samples.
        switched = true
        await expect(page.getByRole('button', { name: 'Eject', exact: true })).toBeVisible()
        if (holdFirst) {
          const stale = page.waitForResponse(async (response) => response.url().endsWith('/api/v1/models')
            && (await response.json()).models.every((model: { loaded: boolean }) => !model.loaded))
          releaseFirst()
          await stale
          await expect(page.getByRole('button', { name: 'Eject', exact: true })).toBeVisible()
        }
        await expect(page.getByRole('button', { name: 'Load', exact: true })).toHaveCount(1)
      } finally {
        releaseFirst()
      }
    })
  }
})
