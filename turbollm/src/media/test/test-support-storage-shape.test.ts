// How the media suites reach stored data (test-support TSUP-C-030.1, TSUP-C-030.2; seam plan section 4.4):
// inspect:tsup-no-private-reads and inspect:tsup-one-storage-probe as scans of the test sources. The private-read scan
// is a line-for-line port of tools/reference/tsup_private_access.py (checked against its vectors first), run with the
// members ConversationStore declares private or protected, read from chat/db.ts with the TypeScript parser.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const TURBOLLM = fileURLToPath(new URL('../../../', import.meta.url))
const SPECS = fileURLToPath(new URL('../../../../specs/test-support/validation/', import.meta.url))
const STORAGE_PROBE = 'src/media/test/test-support/storage-probe.ts'
/** This scan names what it looks for in its own test names, so it leaves itself out. */
const THIS_SCAN = 'src/media/test/test-support-storage-shape.test.ts'
const FORMERLY_FLAKY = ['web/src/screens/ChatScreen.streaming.test.tsx', 'web/src/lib/use-chat-session.test.tsx', 'src/media/gallery/test/import-archive.test.ts']

interface Finding {
  line: number
  member: string
}

interface PrivateAccessCase {
  id: string
  input: { source: string; private_members: string[] }
  expect: { findings: Finding[] }
}

const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g
const LINE_COMMENT = /(^|[\s;{}(),])\/\/[^\n]*/gm

/** tsup_source_text.without_comments: comments blanked, line breaks kept. */
function withoutComments(source: string): string {
  const blanked = source.replace(BLOCK_COMMENT, (comment) => comment.replace(/[^\n]/g, ' '))
  return blanked.replace(LINE_COMMENT, (_match, before: string) => before)
}

function lineOf(text: string, offset: number): number {
  return text.slice(0, offset).split('\n').length
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** tsup_private_access.evaluate: `as unknown as { <member>: … }` and `(x as any).<member>` reads. */
function privateReads(source: string, privateMembers: readonly string[]): Finding[] {
  const text = withoutComments(source)
  const findings: Finding[] = []
  for (const member of privateMembers) {
    const name = escapeRegExp(member)
    const castType = new RegExp(`as\\s+unknown\\s+as\\s+\\{[^}]*?(?<![\\w$])${name}\\??\\s*:`, 'g')
    const castAny = new RegExp(`as\\s+any\\s*\\)\\s*\\.\\s*${name}(?![\\w$])`, 'g')
    for (const pattern of [castType, castAny]) {
      for (const match of text.matchAll(pattern)) findings.push({ line: lineOf(text, match.index ?? 0), member })
    }
  }
  return findings.sort((a, b) => a.line - b.line || a.member.localeCompare(b.member))
}

/** The members ConversationStore declares `private`, `protected` or `#`. */
function conversationStorePrivateMembers(): string[] {
  const path = join(TURBOLLM, 'src/chat/db.ts')
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.ES2022, true)
  const store = source.statements.find((node): node is ts.ClassDeclaration => ts.isClassDeclaration(node) && node.name?.text === 'ConversationStore')
  assert.ok(store, 'chat/db.ts declares ConversationStore')
  const hidden = new Set([ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword])
  return store.members.flatMap((member) => {
    const name = member.name
    if (!name) return []
    if (ts.isPrivateIdentifier(name)) return [name.text]
    const modifiers = ts.canHaveModifiers(member) ? (ts.getModifiers(member) ?? []) : []
    return modifiers.some((modifier) => hidden.has(modifier.kind)) && ts.isIdentifier(name) ? [name.text] : []
  })
}

function filesUnder(folder: string): string[] {
  const root = join(TURBOLLM, folder)
  if (!existsSync(root)) return []
  return (readdirSync(root, { recursive: true }) as string[]).map((path) => join(folder, path)).filter((path) => /\.tsx?$/.test(path) && !path.includes('node_modules'))
}

function isTestSource(path: string): boolean {
  return /\.test\.tsx?$/.test(path) || /(^|\/)(test|test-support)\//.test(path)
}

/** checks.md, Terms: media suites, daemon side (the only side that opens a database). */
function daemonMediaSuiteFiles(): string[] {
  const chat = filesUnder('src/chat').filter((path) => /^src\/chat\/chat-import[^/]*\.test\.ts$/.test(path) || path === 'src/chat/chat-routes.import-files.test.ts')
  return [...filesUnder('src/media').filter(isTestSource), ...chat].filter((path) => path !== THIS_SCAN).sort()
}

/** checks.md, inspect:tsup-no-private-reads, preconditions: the media suites and the three formerly flaky files. */
function privateReadScanFiles(): string[] {
  const web = [...filesUnder('web/src/media').filter(isTestSource), ...filesUnder('web/src/test')]
  return [...new Set([...daemonMediaSuiteFiles(), ...web, ...FORMERLY_FLAKY])].filter((path) => existsSync(join(TURBOLLM, path))).sort()
}

function sourceOf(path: string): string {
  return readFileSync(join(TURBOLLM, path), 'utf8')
}

/** Every match of `pattern` in `paths` (comments blanked) as `file:line text`. */
function matchesIn(paths: readonly string[], pattern: RegExp): string[] {
  return paths.flatMap((path) => {
    const text = withoutComments(sourceOf(path))
    return [...text.matchAll(pattern)].map((match) => `${path}:${lineOf(text, match.index ?? 0)} ${match[0].trim()}`)
  })
}

test('TSUP-C-030.1 control: the scan port answers every tsup_private_access vector as the reference does', () => {
  const vectors = JSON.parse(readFileSync(join(SPECS, 'vectors/tsup_private_access.json'), 'utf8')) as { cases: PrivateAccessCase[] }
  assert.ok(vectors.cases.length > 0, 'the vector file holds cases')
  for (const vector of vectors.cases) {
    assert.deepEqual(privateReads(vector.input.source, vector.input.private_members), vector.expect.findings, vector.id)
  }
})

test('TSUP-C-030.1 inspect:tsup-no-private-reads no media suite file and no formerly flaky file reads a private member of ConversationStore through a cast, and rawDb is gone', () => {
  const members = conversationStorePrivateMembers()
  assert.ok(members.includes('db'), `control: ConversationStore keeps its handle private (members: ${members.join(', ')})`)
  const files = privateReadScanFiles()
  assert.ok(files.includes('src/media/test/test-support/store-fixture.ts'), 'control: the scan covers store-fixture.ts')

  const findings = files.flatMap((path) => privateReads(sourceOf(path), members).map((finding) => `${path}:${finding.line} ${finding.member}`))
  assert.deepEqual(findings, [], 'casts reaching a private member of ConversationStore')
  assert.deepEqual(matchesIn(files, /\brawDb\b/g), [], 'the rawDb helper and its calls')
})

test('TSUP-C-030.2 inspect:tsup-one-storage-probe storage-probe.ts is the only media test module opening turbollm.db, and no other one reads stored rows with SQL', () => {
  assert.ok(existsSync(join(TURBOLLM, STORAGE_PROBE)), `${STORAGE_PROBE} exists`)
  const others = daemonMediaSuiteFiles().filter((path) => path !== STORAGE_PROBE)
  assert.ok(others.length > 50, `control: the scan covers the media suites (${others.length} files)`)

  assert.deepEqual(matchesIn(others, /new\s+DatabaseSync\s*\(|turbollm\.db/g), [], 'a database opened outside the storage probe')
  const readStatement = /\.prepare\(\s*[`'"]\s*(SELECT|PRAGMA|WITH)\b/gi
  assert.deepEqual(matchesIn(others, readStatement), [], 'stored rows read outside the storage probe (deps.db.handle or a store’s own handle)')
})
