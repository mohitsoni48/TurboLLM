// One boot seam for every media test daemon (docs/dexter/test-support-web-typescript-plan.md section 4.2):
// - TSUP-C-020.1 inspect:tsup-one-boot-seam: one seam type and one builder in media-boot-seam.ts, and no other module
//   under the media test folders boots a daemon or declares a second seam shape.
// - TSUP-C-020.2 and TSUP-C-020.4 flow:tsup-restart-keeps-seams: a restart that passes no seam keeps the first boot's
//   gallery clock, workflows, backend instance, platform and other boot options.
// - TSUP-C-021.1 contract:tsup-boot-options-typed: boot options are type-checked against the real media-daemon.ts.
// - TSUP-C-021.2 flow:tsup-boot-options-reach: a media seam and another boot option given together both reach the daemon.
//
// A forwarding (android) daemon forwards every job to its media host and has no workflows of its own
// (media-module.ts:110-112), so the android platform is checked on a daemon of its own: the job, gallery and workflow
// seams need a desktop daemon rendering with the test backend.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=60000 src/media/test/boot-seam.test.ts
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { GalleryClient } from '../gallery/test/test-support/gallery-client'
import type { JobRecord } from './test-support/contract-client'
import { restartMediaDaemon } from './test-support/forward-restart'
import { subscribed } from './test-support/jobs-daemon'
import { bootMediaDaemon, ManualClock, type MediaBootOptions, type MediaDaemon, textToImage } from './test-support/media-daemon'
import { noNegativeManifest, TEXT_TO_IMAGE_DEFAULT_ID } from './test-support/no-negative-workflow'
import { TestBackend } from './test-support/test-backend'

const TEST_DIR = dirname(fileURLToPath(import.meta.url))
const TEST_SUPPORT_DIR = join(TEST_DIR, 'test-support')
const MEDIA_DIR = resolve(TEST_DIR, '..')
const TSCONFIG = resolve(TEST_DIR, '../../../tsconfig.json')
const THIS_FILE = fileURLToPath(import.meta.url)
const SEAM_MODULE = join(TEST_SUPPORT_DIR, 'media-boot-seam.ts')

const JOB_DEADLINE_MS = 30_000
const CALL_DEADLINE_MS = 15_000
/** `value:mggl.download_address_s` in milliseconds: a download address's lifetime on the gallery clock. */
const DOWNLOAD_ADDRESS_MS = 60_000

/** A text to image manifest workflow, given through the workflows manifest seam, that resolves `steps` to 3, a value
 *  the shipped workflow does not use (CHEF-C-107). */
const RESTART_WORKFLOW = { id: TEXT_TO_IMAGE_DEFAULT_ID, name: 'tsup-restart-workflow', version: '7', defaults: { steps: 3 } } as const

/** The gateway boot option the held-text tests use, counting how often a request reads it: every /v1/* request reads
 *  `clientIdleMs` once (gateway.ts, the /v1/* mount). */
function countingGateway() {
  const reads = { count: 0 }
  const gateway = {
    get clientIdleMs() {
      reads.count++
      return 120_000
    },
  }
  return { gateway, reads }
}

/** One loopback request that reaches the gateway's /v1/* mount. */
async function callGateway(daemon: MediaDaemon): Promise<void> {
  const res = await fetch(`${daemon.origin}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'tsup-no-such-model', messages: [{ role: 'user', content: 'tsup gateway seam' }] }),
    signal: AbortSignal.timeout(CALL_DEADLINE_MS),
  })
  await res.arrayBuffer()
}

async function booted(t: TestContext, opts: MediaBootOptions): Promise<{ current: MediaDaemon }> {
  const running = { current: await bootMediaDaemon(opts) }
  t.after(() => running.current.stop())
  return running
}

/** Runs one text to image job to its end on `daemon` and answers its record. */
async function finishedJob(daemon: MediaDaemon, prompt: string): Promise<JobRecord> {
  const events = await subscribed(daemon)
  const answer = await daemon.client.submit(textToImage(prompt))
  assert.ok(answer.status >= 200 && answer.status < 300, `the submission answered ${answer.status} ${JSON.stringify(answer.body)}`)
  const end = await events.waitForEnd(answer.body.id, JOB_DEADLINE_MS)
  assert.equal(end.data.state, 'done', `the job ended ${JSON.stringify(end.data).slice(0, 300)}`)
  const status = await daemon.client.status(answer.body.id)
  assert.equal(status.status, 200, `the job's record answered ${status.status}`)
  return status.body.record
}

/** Asks for a download address of `mediaId`, checks its expiry is on `galleryClock`, moves that clock past it and
 *  answers the status a use of the address gets. */
async function addressStatusAfterExpiry(daemon: MediaDaemon, galleryClock: ManualClock, mediaId: string): Promise<{ expiresAt: number; statusAfter: number }> {
  const gallery = GalleryClient.owner(daemon.origin)
  const address = await gallery.address(mediaId, { purpose: 'download', tz: 'UTC' })
  assert.equal(address.status, 200, `the download address answered ${address.status} ${JSON.stringify(address.body).slice(0, 200)}`)
  const expiresAt = address.body.expires_at
  galleryClock.advance(DOWNLOAD_ADDRESS_MS + 1)
  const used = await gallery.transfer(address.body.url)
  return { expiresAt, statusAfter: used.status }
}

test('TSUP-C-020.2 a restarted media test daemon keeps the gallery clock and the workflows of its first boot', async (t) => {
  const backend = new TestBackend()
  const galleryClock = new ManualClock(Date.UTC(2026, 5, 1, 12))
  const workflowManifest = noNegativeManifest({ name: RESTART_WORKFLOW.name, version: RESTART_WORKFLOW.version, steps: RESTART_WORKFLOW.defaults.steps })
  const daemon = await booted(t, { backends: { test: backend }, gallery: { clock: galleryClock }, workflowManifest })

  daemon.current = await restartMediaDaemon(daemon.current)
  const record = await finishedJob(daemon.current, 'a fox after the restart')

  assert.deepEqual(record.workflow, { id: RESTART_WORKFLOW.id, name: RESTART_WORKFLOW.name, version: RESTART_WORKFLOW.version }, 'the record names the test workflow (workflows seam)')
  assert.equal(record.resolved.steps, RESTART_WORKFLOW.defaults.steps, 'the test workflow resolved steps (workflows seam)')
  assert.equal(record.media_ids.length, 1, `the job made one item: ${JSON.stringify(record.media_ids)}`)
  const startedAt = galleryClock.now()
  const address = await addressStatusAfterExpiry(daemon.current, galleryClock, record.media_ids[0])
  assert.equal(address.expiresAt, startedAt + DOWNLOAD_ADDRESS_MS, 'the address expiry follows the gallery’s manual clock')
  assert.equal(address.statusAfter, 404, 'the address is refused once the gallery’s manual clock passes its expiry')
})

test('TSUP-C-020.4 a restarted media test daemon keeps its test-backend instance and its other boot options', async (t) => {
  const backend = new TestBackend()
  const { gateway, reads } = countingGateway()
  const daemon = await booted(t, { backends: { test: backend }, boot: { gateway } })

  daemon.current = await restartMediaDaemon(daemon.current)
  await finishedJob(daemon.current, 'a fox after the restart')
  const readsBefore = reads.count
  await callGateway(daemon.current)

  assert.equal(backend.accepted.length, 1, 'the first boot’s test-backend instance accepted the restarted daemon’s job')
  assert.ok(reads.count > readsBefore, 'the restarted daemon’s gateway read the gateway boot option of the first boot')
})

test('TSUP-C-020.4 a restarted media test daemon keeps the android platform of its first boot', async (t) => {
  const daemon = await booted(t, { platform: 'android' })
  const first = await daemon.current.client.generationStatus()
  assert.equal(first.status, 200)
  const forwarding = { availability: 'forward_not_configured', storage: null, forwardedClassifier: true }
  const shownBy = (body: Record<string, unknown>) => ({
    availability: body.availability,
    storage: body.storage,
    forwardedClassifier: (body.nsfw as { classifier?: { forwarded?: unknown } } | undefined)?.classifier?.forwarded,
  })
  assert.deepEqual(shownBy(first.body), forwarding, 'the first boot shows the android platform’s forwarding device')

  daemon.current = await restartMediaDaemon(daemon.current)
  const restarted = await daemon.current.client.generationStatus()

  assert.equal(restarted.status, 200)
  assert.deepEqual(shownBy(restarted.body), forwarding, 'the restarted daemon still shows the android platform’s forwarding device')
})

test('TSUP-C-021.2 a media seam and the gateway boot option given in one boot both reach the daemon', async (t) => {
  const backend = new TestBackend()
  const galleryClock = new ManualClock(Date.UTC(2026, 5, 1, 12))
  const { gateway, reads } = countingGateway()
  const daemon = await booted(t, { backends: { test: backend }, gallery: { clock: galleryClock }, boot: { gateway } })

  const record = await finishedJob(daemon.current, 'a fox')
  const readsBefore = reads.count
  await callGateway(daemon.current)
  const startedAt = galleryClock.now()
  const address = await addressStatusAfterExpiry(daemon.current, galleryClock, record.media_ids[0])

  assert.equal(backend.accepted.length, 1, 'the given test-backend accepted the job (media seam kept)')
  assert.ok(reads.count > readsBefore, 'the gateway read the gateway boot option (other boot option kept)')
  assert.equal(address.expiresAt, startedAt + DOWNLOAD_ADDRESS_MS, 'the address expiry follows the gallery’s manual clock')
  assert.equal(address.statusAfter, 404, 'the address is refused once the gallery’s manual clock passes its expiry')
})

const TYPE_PROBES = {
  correct: 'export const booted = bootMediaDaemon({ boot: { gateway: { clientIdleMs: 1_000 } } })',
  misspelt: 'export const booted = bootMediaDaemon({ boot: { gatway: { clientIdleMs: 1_000 } } })',
  wrongShape: "export const booted = bootMediaDaemon({ boot: { gateway: { clientIdleMs: 'soon' } } })",
  mediaInBoot: "export const booted = bootMediaDaemon({ boot: { media: { platform: 'android' } } })",
} as const

type TypeProbe = keyof typeof TYPE_PROBES

let typeErrors: Record<TypeProbe, string[]> | null = null

/** The type errors of each probe text, checked as a file beside media-daemon.ts with tsconfig.json's options; one
 *  program for all four probes. */
function typeErrorsOf(probe: TypeProbe): string[] {
  typeErrors ??= checkProbes()
  return typeErrors[probe]
}

function checkProbes(): Record<TypeProbe, string[]> {
  const config = ts.parseJsonConfigFileContent(ts.readConfigFile(TSCONFIG, ts.sys.readFile).config, ts.sys, dirname(TSCONFIG))
  const sources = new Map<string, string>()
  const pathOf = (probe: TypeProbe) => join(TEST_SUPPORT_DIR, `tsup-boot-options-probe-${probe}.ts`)
  for (const [probe, line] of Object.entries(TYPE_PROBES)) sources.set(pathOf(probe as TypeProbe), `import { bootMediaDaemon } from './media-daemon'\n${line}\n`)
  const host = ts.createCompilerHost(config.options)
  const readFile = host.readFile.bind(host)
  const fileExists = host.fileExists.bind(host)
  const getSourceFile = host.getSourceFile.bind(host)
  host.readFile = (path) => sources.get(path) ?? readFile(path)
  host.fileExists = (path) => sources.has(path) || fileExists(path)
  host.getSourceFile = (path, language, ...rest) => {
    const source = sources.get(path)
    return source === undefined ? getSourceFile(path, language, ...rest) : ts.createSourceFile(path, source, language)
  }
  const program = ts.createProgram([...sources.keys()], { ...config.options, noUnusedLocals: false }, host)
  const errorsOf = (probe: TypeProbe) =>
    ts.getPreEmitDiagnostics(program, program.getSourceFile(pathOf(probe))).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
  return { correct: errorsOf('correct'), misspelt: errorsOf('misspelt'), wrongShape: errorsOf('wrongShape'), mediaInBoot: errorsOf('mediaInBoot') }
}

test('TSUP-C-021.1 a correct boot option passed to the media test daemon type-checks with no diagnostics', () => {
  assert.deepEqual(typeErrorsOf('correct'), [])
})

test('TSUP-C-021.1 a misspelt boot option key (gatway) fails the type check naming the key', () => {
  const errors = typeErrorsOf('misspelt')
  assert.ok(errors.length > 0, 'the misspelt key "gatway" type-checks')
  assert.ok(errors.some((e) => e.includes('gatway')), `no error names "gatway": ${JSON.stringify(errors)}`)
})

test('TSUP-C-021.1 a known boot option of the wrong shape fails the type check on that option', () => {
  const errors = typeErrorsOf('wrongShape')
  assert.ok(errors.length > 0, 'gateway.clientIdleMs given as a string type-checks')
  assert.ok(errors.some((e) => e.includes('string') && e.includes('number')), `no error on the option's type: ${JSON.stringify(errors)}`)
})

test('TSUP-C-021.1 a media key passed inside the other boot options fails the type check', () => {
  const errors = typeErrorsOf('mediaInBoot')
  assert.ok(errors.length > 0, 'a media key inside the other boot options type-checks, so it could replace the media seam whole')
  assert.ok(errors.some((e) => e.includes('media')), `no error names the media key: ${JSON.stringify(errors)}`)
})

/** The code of a TypeScript source with its comments removed, so a call or declaration named in a comment is not
 *  counted. */
function codeOf(file: string): string {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest)
  return ts.createPrinter({ removeComments: true }).printFile(source)
}

/** Every TypeScript module in a test folder under src/media/ (a folder named `test`, `test-support` or below one). */
function mediaTestModules(): string[] {
  const found: string[] = []
  const walk = (dir: string, inTest: boolean) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path, inTest || entry.name === 'test' || entry.name === 'test-support')
      else if (inTest && entry.name.endsWith('.ts')) found.push(path)
    }
  }
  walk(MEDIA_DIR, false)
  return found
}

test('TSUP-C-020.1 media-boot-seam.ts exports the one seam type and the one builder', () => {
  const code = codeOf(SEAM_MODULE)
  for (const name of ['daemonBootOptions', 'bootWithSeam', 'mergeSeams']) {
    assert.match(code, new RegExp(`export\\s+(async\\s+)?(function|const)\\s+${name}\\b`), `media-boot-seam.ts does not export ${name}`)
  }
  assert.match(code, /export\s+(type|interface)\s+MediaSeam\b/, 'media-boot-seam.ts does not export the MediaSeam type')
  assert.match(code, /export\s+(type|interface)\s+BootSeam\b/, 'media-boot-seam.ts does not export the BootSeam type')
})

test('TSUP-C-020.1 no other module under the media test folders boots a daemon, passes media inside other boot options, or declares a second seam shape', () => {
  const others = mediaTestModules().filter((file) => file !== SEAM_MODULE && file !== THIS_FILE)
  const found: string[] = []
  for (const file of others) {
    const code = codeOf(file)
    const at = relative(MEDIA_DIR, file)
    if (/\bbootDaemon\s*\(/.test(code)) found.push(`${at}: calls bootDaemon`)
    if (/\bbootTestDaemon\s*\(/.test(code)) found.push(`${at}: calls bootTestDaemon`)
    if (/\bboot\s*:\s*\{\s*media\b/.test(code)) found.push(`${at}: passes media inside the other boot options`)
    if (/\b(interface\s+MediaSeam\b|type\s+MediaSeam\s*=)/.test(code)) found.push(`${at}: declares its own MediaSeam`)
  }
  assert.deepEqual(found, [])
})

test('TSUP-C-020.1 boot, restart, boot on a data folder and the link-pair restart all go through the one builder', () => {
  const definers = new Map<string, string>()
  for (const file of mediaTestModules()) {
    if (file === THIS_FILE) continue
    const code = codeOf(file)
    for (const name of ['bootMediaDaemon', 'restartMediaDaemon', 'bootOnDataDir']) {
      if (new RegExp(`export\\s+(async\\s+)?function\\s+${name}\\b`).test(code)) definers.set(name, file)
    }
  }
  const unrouted: string[] = []
  for (const name of ['bootMediaDaemon', 'restartMediaDaemon', 'bootOnDataDir']) {
    const file = definers.get(name)
    if (!file) unrouted.push(`${name}: not found`)
    else if (!/\b(bootWithSeam|mergeSeams)\s*\(/.test(codeOf(file))) unrouted.push(`${name} (${relative(MEDIA_DIR, file)}): does not call bootWithSeam or mergeSeams`)
  }
  assert.deepEqual(unrouted, [])
  const pair = codeOf(join(TEST_SUPPORT_DIR, 'forward-pair.ts'))
  assert.match(pair, /restartMediaDaemon\(\s*pair\.forwarder\s*\)/, 'restartForwarder does not restart F with its own seam (restartMediaDaemon(pair.forwarder))')
})
