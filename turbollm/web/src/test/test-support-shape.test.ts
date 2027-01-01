// The shape of the web test support (inspect:tsup-fetch-replaced-once, inspect:tsup-one-media-store,
// inspect:tsup-gallery-daemon-split, inspect:tsup-no-test-toast-host): read from the sources, as the checks read them.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// jsdom rewrites import.meta.url to an http:// origin, so the sources are found from the runner's folder (turbollm/web).
const WEB_SOURCES = join(process.cwd(), 'src')
const TEST_SUPPORT = join(WEB_SOURCES, 'test')
const THIS_FILE = join(TEST_SUPPORT, 'test-support-shape.test.ts')

const FETCH_REPLACEMENTS = [
  /stubGlobal\(\s*['"]fetch['"]/g,
  /(?:globalThis|window|global)\.fetch\s*=(?!=)/g,
  /spyOn\(\s*(?:globalThis|window|global)\s*,\s*['"]fetch['"]/g,
]
const MEDIA_READ_BY_ID_ROUTE = '\\/api\\/v1\\/media\\/([^/]+)$/'
const SPLIT_MODULES = ['mggl-gallery-store', 'mggl-gallery-routes', 'mggl-transfer-routes', 'fake-xhr']
const APP_HARNESSES = ['mgen-app', 'mggl-app', 'mgch-chat-app']

describe('web test support shape', () => {
  it('TSUP-C-040.1 the page fetch is replaced exactly once in web/src/test and web/src/media, in the route table module', () => {
    const replacements = [...sourcesUnder(TEST_SUPPORT), ...sourcesUnder(join(WEB_SOURCES, 'media'))].flatMap((file) =>
      FETCH_REPLACEMENTS.flatMap((pattern) => [...source(file).matchAll(pattern)].map(() => relative(WEB_SOURCES, file))),
    )
    expect(replacements).toEqual(['test/fake-daemon-table.ts'])
  })

  it('TSUP-C-041.1 one fake media store: the chat daemon keeps no media items, and the one media read by ID route is the gallery routes module', () => {
    const chatDaemon = source(join(TEST_SUPPORT, 'mgch-chat-daemon.ts'))
    expect(chatDaemon).not.toMatch(/media_items|mediaItems\s*=\s*new Map/)
    const answering = sourcesUnder(TEST_SUPPORT).filter((file) => source(file).includes(MEDIA_READ_BY_ID_ROUTE))
    expect(answering.map((file) => relative(WEB_SOURCES, file))).toEqual(['test/mggl-gallery-routes.ts'])
  })

  it('TSUP-C-043.1 web tests take installGalleryDaemon only from mggl-gallery-daemon and import none of its split modules', () => {
    const tests = sourcesUnder(WEB_SOURCES).filter((file) => /\.test\.tsx?$/.test(file) && file !== THIS_FILE)
    const wrongImports = tests.flatMap((file) => {
      const text = source(file)
      const split = SPLIT_MODULES.filter((module) => new RegExp(`from\\s+['"][./]*(?:test/)?${module}['"]`).test(text))
      const gallery = [...text.matchAll(/import\s*{[^}]*\binstallGalleryDaemon\b[^}]*}\s*from\s*['"]([^'"]+)['"]/g)].map((match) => match[1])
      const elsewhere = gallery.filter((from) => !/(?:^|\/)mggl-gallery-daemon$/.test(from))
      return [...split, ...elsewhere].map((module) => `${relative(WEB_SOURCES, file)} imports ${module}`)
    })
    expect(wrongImports).toEqual([])
  })

  it('TSUP-C-043.2 the gallery daemon is split into an item store, gallery routes, transfer routes and a fake upload transport', () => {
    const modules = Object.fromEntries(SPLIT_MODULES.map((module) => [module, join(TEST_SUPPORT, `${module}.ts`)]))
    expect(SPLIT_MODULES.filter((module) => !existsSync(modules[module]))).toEqual([])
    const store = source(modules['mggl-gallery-store'])
    expect(store).toMatch(/\bclass\s+GalleryItemStore\b/)
    expect(store).not.toMatch(/\.route\(|\bfetch\b|XMLHttpRequest/)
    for (const routes of ['mggl-gallery-routes', 'mggl-transfer-routes']) {
      expect(source(modules[routes]), routes).not.toMatch(/new Map<\s*string\s*,\s*GalleryItem\s*>|new GalleryItemStore\(/)
    }
    const transport = source(modules['fake-xhr'])
    expect(transport).toMatch(/\bfakeXhrClass\b/)
    expect(transport).not.toMatch(/new Map\b|GalleryItemStore|\.route\(/)
  })

  it('TSUP-C-042.3 no test or harness that renders the app mounts a toast host of its own', () => {
    const rendersApp = (text: string) =>
      /<App\b/.test(text) || APP_HARNESSES.some((harness) => new RegExp(`from\\s+['"][./]*(?:test/)?${harness}['"]`).test(text))
    const candidates = sourcesUnder(WEB_SOURCES).filter((file) => /\.test\.tsx?$/.test(file) || file.startsWith(TEST_SUPPORT))
    const mounting = candidates.filter((file) => file !== THIS_FILE && rendersApp(source(file)) && /<Toaster\b/.test(source(file)))
    expect(mounting.map((file) => relative(WEB_SOURCES, file))).toEqual([])
  })
})

function source(file: string): string {
  return readFileSync(file, 'utf8')
}

function sourcesUnder(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
}
