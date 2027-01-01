// One daemon log capture in the test sources (test-support TSUP-C-034.6; seam plan section 4.7):
// inspect:tsup-one-log-capture as a scan. The nsfw-blur suites' own capture (test-support/judge-log.ts) is gone and
// nothing imports it; among the media test sources and every test-support module under src/, jobs-capture.ts is the
// only daemon log capture that assigns a console method or a stream's write; the nsfw-blur suites that read log lines
// take them from captureDaemonLog. Two unit rigs of other features also assign a console method, and capture no daemon
// log: each stands in for the console output of the one unit it drives (UNIT_CONSOLE_STAND_INS). The production nsfw/judge-log.ts (a different folder) is not test support and stays.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../../', import.meta.url))
const JUDGE_LOG = 'media/nsfw/test/test-support/judge-log'
const JOBS_CAPTURE = 'media/test/test-support/jobs-capture.ts'
/** flow:tsup-log-capture's own recorder below the capture, and this scan, which names the patterns it looks for. */
const CHECK_INSTRUMENTS = new Set(['media/test/log-capture.test.ts', 'media/test/log-capture-sources.test.ts'])
/** Unit rigs that replace a console method as the warning sink of the unit they drive, with no daemon: downloads-safety's
 *  download manager rig (a sink a test can make fail) and gpu-guard-split's guard rig (the guard's lines in the
 *  vector effects). */
const UNIT_CONSOLE_STAND_INS = ['downloads/test/test-support/download-harness.ts', 'engines/test/test-support/guard-rig.ts']

const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g
const LINE_COMMENT = /(^|[\s;{}(),])\/\/[^\n]*/gm

function withoutComments(source: string): string {
  return source.replace(BLOCK_COMMENT, (comment) => comment.replace(/[^\n]/g, ' ')).replace(LINE_COMMENT, (_match, before: string) => before)
}

function sourcesUnderSrc(): string[] {
  return (readdirSync(SRC, { recursive: true }) as string[]).filter((path) => /\.tsx?$/.test(path) && !path.includes('node_modules')).sort()
}

function isMediaTestSource(path: string): boolean {
  return path.startsWith('media/') && (/\.test\.ts$/.test(path) || /(^|\/)(test|test-support)\//.test(path))
}

function isTestSupportModule(path: string): boolean {
  return /(^|\/)test-support\//.test(path)
}

function textOf(path: string): string {
  return withoutComments(readFileSync(join(SRC, path), 'utf8'))
}

/** The module specifiers a source imports or re-exports, resolved against its folder, without extension. */
function importedModules(path: string): string[] {
  const specifiers = [...textOf(path).matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((match) => match[1])
  return specifiers.filter((specifier) => specifier.startsWith('.')).map((specifier) => resolve(dirname(join(SRC, path)), specifier).replace(/\.tsx?$/, ''))
}

const OUTPUT_PATCH = /console\.(?:log|info|warn|error|debug)\s*=(?!=)|console\[[^\]]+\]\s*=(?!=)|\.write\s*=(?!=)/

test('TSUP-C-034.6 inspect:tsup-one-log-capture test-support/judge-log.ts no longer exists and no source imports it', () => {
  assert.equal(existsSync(join(SRC, `${JUDGE_LOG}.ts`)), false, `${JUDGE_LOG}.ts is deleted`)
  const judgeLog = join(SRC, JUDGE_LOG)
  assert.deepEqual(
    sourcesUnderSrc().filter((path) => importedModules(path).includes(judgeLog)),
    [],
    'sources importing the test-support judge-log',
  )
})

test('TSUP-C-034.6 inspect:tsup-one-log-capture jobs-capture.ts is the only media test source or test-support module that assigns a console method or a stream’s write, besides the unit rigs that stand in for one unit’s console', () => {
  const scanned = sourcesUnderSrc().filter((path) => (isMediaTestSource(path) || isTestSupportModule(path)) && !CHECK_INSTRUMENTS.has(path))
  assert.ok(scanned.length > 100, `control: the scan covers the media suites and test support (${scanned.length} files)`)
  assert.deepEqual(
    scanned.filter((path) => OUTPUT_PATCH.test(textOf(path))),
    [...UNIT_CONSOLE_STAND_INS, JOBS_CAPTURE].sort(),
  )
  for (const rig of UNIT_CONSOLE_STAND_INS) {
    assert.doesNotMatch(textOf(rig), /\.write\s*=(?!=)|process\.(stdout|stderr)/, `${rig} touches no output stream, so it captures no daemon log`)
  }
})

test('TSUP-C-034.6 inspect:tsup-one-log-capture every nsfw-blur suite that reads log lines takes them from captureDaemonLog', () => {
  const suites = sourcesUnderSrc().filter((path) => /^media\/nsfw\/test\/[^/]+\.test\.ts$/.test(path))
  const readingLogs = suites.filter((path) => /\b(verdictLines|verdictLinesOf|judgingLines|workerLogOf)\b/.test(textOf(path)))
  assert.deepEqual(
    readingLogs,
    ['media/nsfw/test/forwarding.test.ts', 'media/nsfw/test/judging.test.ts', 'media/nsfw/test/persistence.test.ts', 'media/nsfw/test/worker-order.test.ts'],
    'control: the suites reading log lines',
  )
  const capture = join(SRC, JOBS_CAPTURE).replace(/\.ts$/, '')
  assert.deepEqual(
    readingLogs.filter((path) => !importedModules(path).includes(capture) || !/\bcaptureDaemonLog\(\)/.test(textOf(path))),
    [],
    'suites reading log lines without captureDaemonLog',
  )
})
