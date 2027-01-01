import { test, expect } from '@playwright/test'
import { DOWNLOAD_ID, REPO, REPO_FILE, mockDownloads } from './fixtures/downloads-mocks'
import { modelEntry } from './fixtures/models-mocks'

// Models → Discover in a real browser: a model file is downloaded, paused, resumed and discarded. The Vitest suites for the
// Downloads panel and the repo details replace the query hooks, so the path from the click, through the requests
// and the repeated reads of the list, to what the row says is only exercised here.

const LLAMA = modelEntry({ key: 'llama-3.1-8b-instruct-q4', name: 'Llama 3.1 8B Instruct' })
const SMOL = modelEntry({ key: 'smollm2-135m-instruct-q6', name: 'SmolLM2 135M Instruct', quant: 'Q6_K', sizeBytes: REPO_FILE.sizeBytes, sizeLabel: '132 MB' })

test.describe('Model downloads', () => {
  test('a file downloaded from Discover shows its progress and ends up in the Library', async ({ page }) => {
    const downloads = await mockDownloads(page, { library: [LLAMA], added: SMOL })
    await page.goto('/models')
    await expect(page.getByRole('button', { name: 'Library (1)' })).toBeVisible()
    await page.getByRole('button', { name: 'Discover', exact: true }).click()
    await page.getByRole('button', { name: REPO }).click()
    await page.getByRole('button', { name: 'Download', exact: true }).click()

    const row = page.getByTestId(`download-row-${DOWNLOAD_ID}`)
    await expect(row).toContainText(REPO_FILE.name)
    await expect(row).toContainText('0% · 0 MB of 138 MB')
    expect(downloads.startBody).toMatchObject({ repo: REPO, rfilename: REPO_FILE.name, sha256: REPO_FILE.sha256 })

    downloads.receive(69_000_000)
    await expect(row).toContainText('50% · 69 MB of 138 MB · 4.7 MB/s')

    downloads.finish()
    await expect(row).toContainText('added to library')
    // The repo is still open, and now offers the file it has instead of a second download.
    await expect(page.getByRole('button', { name: 'Load', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeHidden()
    await page.getByRole('button', { name: 'Library (2)' }).click()
    await expect(page.getByText(SMOL.name, { exact: true })).toBeVisible()
    expect(downloads.writes).toEqual(['POST /api/v1/downloads'])
  })

  test('a paused download keeps its place, and Resume goes on from there', async ({ page }) => {
    const downloads = await mockDownloads(page, { received: 55_200_000 })
    await page.goto('/models')
    await page.getByRole('button', { name: 'Discover', exact: true }).click()

    const row = page.getByTestId(`download-row-${DOWNLOAD_ID}`)
    const pause = row.getByRole('button', { name: 'Pause' })
    const resume = row.getByRole('button', { name: 'Resume' })
    await expect(row).toContainText('40% · 55 MB of 138 MB')

    await pause.click()
    await expect(row).toContainText('Paused · 55 MB of 138 MB')
    await expect(pause).toBeHidden()

    await resume.click()
    await expect(row).toContainText('Queued…')
    await expect(resume).toBeHidden()

    // Nothing announces the start of the transfer: the page has to be reading the list again by itself.
    downloads.receive(82_800_000)
    await expect(row).toContainText('60% · 83 MB of 138 MB')
    await expect(pause).toBeEnabled()
    expect(downloads.writes).toEqual([
      `POST /api/v1/downloads/${DOWNLOAD_ID}/pause`,
      `POST /api/v1/downloads/${DOWNLOAD_ID}/resume`,
    ])
  })

  test('discarding a large partial download asks first: "Keep it" changes nothing, "Discard" removes it', async ({ page }) => {
    const downloads = await mockDownloads(page, { received: 55_200_000 })
    await page.goto('/models')
    await page.getByRole('button', { name: 'Discover', exact: true }).click()

    const row = page.getByTestId(`download-row-${DOWNLOAD_ID}`)
    const discard = row.getByRole('button', { name: 'Discard' })
    const question = page.getByRole('alertdialog', { name: 'Discard this download?' })
    await row.getByRole('button', { name: 'Pause' }).click()
    await discard.click()
    await expect(question).toContainText('the 55 MB downloaded so far will be deleted')

    await question.getByRole('button', { name: 'Keep it' }).click()
    await expect(question).toBeHidden()
    await expect(row).toContainText('Paused · 55 MB of 138 MB')
    expect(downloads.writes).toEqual([`POST /api/v1/downloads/${DOWNLOAD_ID}/pause`])

    await discard.click()
    await question.getByRole('button', { name: 'Discard' }).click()
    await expect(row).toBeHidden()
    expect(downloads.writes).toEqual([
      `POST /api/v1/downloads/${DOWNLOAD_ID}/pause`,
      `DELETE /api/v1/downloads/${DOWNLOAD_ID}`,
    ])
  })

  test('a failed download says why, and Resume goes on from what it has', async ({ page }) => {
    const downloads = await mockDownloads(page, { received: 55_200_000 })
    await page.goto('/models')
    await page.getByRole('button', { name: 'Discover', exact: true }).click()

    const row = page.getByTestId(`download-row-${DOWNLOAD_ID}`)
    const reason = 'huggingface.co closed the connection before the whole file arrived.'
    await expect(row).toContainText('40% · 55 MB of 138 MB')
    downloads.fail(reason)
    await expect(row).toContainText(reason)

    await row.getByRole('button', { name: 'Resume' }).click()
    await expect(row).toContainText('Queued…')
    await expect(row).not.toContainText(reason)

    downloads.receive(82_800_000)
    await expect(row).toContainText('60% · 83 MB of 138 MB')
    downloads.finish()
    await expect(row).toContainText('added to library')
    expect(downloads.writes).toEqual([`POST /api/v1/downloads/${DOWNLOAD_ID}/resume`])
  })
})
