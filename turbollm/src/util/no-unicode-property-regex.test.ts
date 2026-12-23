// Regression guard: the embedded Android runtime (nodejs-mobile, Node 18 without full ICU data) cannot PARSE a
// `\p{...}` Unicode-property regex literal. That is a module-load failure, not a catchable error, so one such literal
// anywhere in the daemon source aborts the app at launch before any of its code runs (GitHub #52 added two:
// attachments.ts and sandbox-process.ts). Build such a pattern with `new RegExp(string)` behind a fallback, as
// research-service.ts does, or use util/invisible-chars.ts.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const SRC = join(import.meta.dirname, '..')
// A single backslash then `p{`: the literal form. The string form `'\\p{'` has two backslashes and parses fine.
const LITERAL_PROPERTY_ESCAPE = /(?<!\\)\\p\{/

function productionSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return productionSources(path)
    return /\.(ts|mts|cts)$/.test(entry.name) && !/\.test\.[mc]?ts$/.test(entry.name) ? [path] : []
  })
}

const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line)

test('no daemon source file has a \\p{...} regex literal that nodejs-mobile cannot parse', () => {
  const offenders = productionSources(SRC).flatMap((file) =>
    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .flatMap((line, index) => (!isComment(line) && LITERAL_PROPERTY_ESCAPE.test(line) ? [`${file}:${index + 1}`] : [])),
  )
  assert.deepEqual(offenders, [])
})

// The line scan above misses the string form (`new RegExp('\\\\p{L}', 'u')`), which throws where it runs unless a try
// guards it. This applies the Android release check itself, so that failure shows up before a release does.
// TypeScript sources only: the release check also reads the bundled dependencies and copied .mjs/.cjs files.
test('no daemon source file builds an unguarded \\p{...} regex that the Android release check rejects', async () => {
  const verifier = join(SRC, '..', '..', 'android', 'scripts', 'verify-release-bundle.mjs')
  const { unicodePropertyFailures } = await import(pathToFileURL(verifier).href)
  const sources = Object.fromEntries(productionSources(SRC).map((file) => [relative(SRC, file), asJavaScript(file)]))
  assert.deepEqual(unicodePropertyFailures(sources), [])
})

function asJavaScript(file: string): string {
  const compilerOptions = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext }
  return ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions }).outputText
}
