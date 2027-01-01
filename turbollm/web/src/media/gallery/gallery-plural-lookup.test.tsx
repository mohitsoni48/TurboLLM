// inspect:mggl-plural-lookup (MGGL-C-109's plural rule for MGGL-C-062): every `mggl.` count string is turned into
// text by the one lookup that picks the form by the locale's plural category, for the screen and the live region
// alike. The app runs in the plural probe locale (pl-PL rules, every count string rendering its key and the category
// chosen) with 1, 2, 5 and 22 items; a source scan finds any count key filled without that lookup.
import { closeGalleryApp, findIn, openGalleryApp, textOf } from '../../test/mggl-app'
import { fireEvent, waitFor } from '@testing-library/react'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { recordAnnouncements } from '../../test/mgen-a11y'
import { GALLERY_STRINGS, pluralForms } from '../../test/mggl-spec'
import { seedChatsAB, seedInOrder } from '../../test/mggl-scenes'
import { MgenStringsProvider } from '../mgen-strings'

vi.setConfig({ testTimeout: 60_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const COUNT_KEYS = Object.entries(GALLERY_STRINGS)
  .filter(([key, text]) => key.startsWith('mggl.') && pluralForms(text) !== null)
  .map(([key]) => key)

const probeForms = (key: string) => ['one', 'few', 'many', 'other'].map((category) => `${category}: [${key}:${category} {count}]`).join(' / ')
const PROBE_CATALOGUE = Object.fromEntries(COUNT_KEYS.map((key) => [key, probeForms(key)]))
const probeLocale = (app: ReactNode) => <MgenStringsProvider catalogue={PROBE_CATALOGUE}>{app}</MgenStringsProvider>

describe('inspect:mggl-plural-lookup', () => {
  for (const [count, category] of [
    [1, 'one'],
    [2, 'few'],
    [5, 'many'],
    [22, 'few'],
  ] as const) {
    it(`MGGL-C-109 MGGL-C-062.1 MGGL-C-062.2 in pl-PL ${count} items read the ${category} form in the storage figure, the result count and its announcement`, async () => {
      vi.spyOn(navigator, 'language', 'get').mockReturnValue('pl-PL')
      const ids = Array.from({ length: count }, (_, index) => `i${index + 1}`)
      const { tab } = await openGalleryApp(
        '/workspace/media',
        {},
        (d) => {
          seedChatsAB(d)
          seedInOrder(d, ids.map((id) => ({ id, chat: 'A' })))
        },
        probeLocale,
      )
      await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(`[mggl.storage:${category} ${count}]`))
      const log = recordAnnouncements()
      fireEvent.click(await findIn(tab.root, 'mggl.filter.type.images'))
      await waitFor(async () => expect(await textOf(tab.root, 'mggl.result_count')).toBe(`[mggl.result_count:${category} ${count}]`))
      await waitFor(() => expect(log.announcements.map((a) => a.text)).toContain(`[mggl.result_count:${category} ${count}]`))
      log.stop()
    })
  }

  it('MGGL-C-109 no gallery source fills a count string except through the one plural lookup', () => {
    expect(COUNT_KEYS.length).toBeGreaterThanOrEqual(12)
    const webSrc = join(import.meta.dirname, '..', '..')
    const direct = new RegExp(String.raw`\bt\(\s*['"](${COUNT_KEYS.map((key) => key.replace(/\./g, '\\.')).join('|')})['"]`)
    const offenders = sourceFiles(webSrc)
      .filter((file) => direct.test(readFileSync(file, 'utf8')))
      .map((file) => relative(webSrc, file))
    expect(offenders, 'files that fill a count string without the plural lookup').toEqual([])
  })
})

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'test' || name === 'node_modules' ? [] : sourceFiles(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}
