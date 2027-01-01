// Media descriptions in both export forms (plan section 2, domain/export-descriptions.ts): text-only without bytes,
// sizes or hashes; with media naming entries `media/<n>.<ext>` with their sizes and hashes; deleted items as
// descriptions only; hidden-branch items absent. The vectors write each entry name as `media/<n>.<ext>`: the answer's
// numbers are checked to be unique within the export and are then compared as `<n>`.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { galleryCaseCriteria, galleryVectorTestName, loadGalleryVectors } from './test-support/gallery-vectors'

interface Described {
  files_included: unknown
  messages: { id: string; media?: { entry?: string }[] }[]
  entries: number
}

const vectors = loadGalleryVectors<unknown, Described>('mggl_export_descriptions')

for (const entry of vectors.cases) {
  test(galleryVectorTestName(vectors, entry), async () => {
    const exportDescriptions = await seamFunction<(input: unknown) => Described>(
      'media/gallery/domain/export-descriptions.ts',
      'exportDescriptions',
      galleryCaseCriteria(vectors, entry),
    )
    const answer = exportDescriptions(entry.input)
    const names = answer.messages.flatMap((m) => (m.media ?? []).map((d) => d.entry)).filter((name): name is string => name !== undefined)
    assert.equal(new Set(names).size, names.length, `entry names are unique: ${names.join(', ')}`)
    for (const name of names) assert.match(name, /^media\/\d+\.[a-z0-9]+$/, `entry ${name} lies under media/ with a number`)
    assert.deepEqual(numbered(answer), entry.expect)
  })
}

function numbered(answer: Described): Described {
  return JSON.parse(JSON.stringify(answer).replace(/"media\/\d+\./g, '"media/<n>.')) as Described
}
