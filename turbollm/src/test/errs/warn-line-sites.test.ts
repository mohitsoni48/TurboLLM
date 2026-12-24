// inspect:errs-warn-line-sites (ERRS-C-101.1), flow:errs-warn-line-privacy (ERRS-C-101.2) and the one-capture rule
// (ERRS-W-001.3), checks.md. The inventory: every in-scope site has a test that forces its failure and judges the
// captured lines with errs_warn_lines (count 1, its component and the error's message or code) with the planted
// secrets forbidden. Deleting a site's log call makes its test fail; that half is shown by the red runs of those
// tests before the change and by running each once with the call removed after it (checks.md), not here.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { captureDaemonLog, type LogCapture, type LogEntry } from '../../media/test/test-support/jobs-capture'
import { assertDaemonWarnLines, PLANTED_TEXTS } from '../test-support/errs/warn-lines'

const TURBOLLM = fileURLToPath(new URL('../../../', import.meta.url))

/** Each in-scope site, the test file that forces it, and the criterion naming its line. */
const SITES: { site: string; file: string; criterion: string; judge: RegExp }[] = [
  { site: 'reload after ComfyUI', file: 'src/engines/comfy-guard.errs-restore.characterisation.test.ts', criterion: 'ERRS-C-001.1', judge: /assertDaemonWarnLines/ },
  { site: 'restore skipped: engine failed', file: 'src/engines/comfy-guard.errs-restore.test.ts', criterion: 'ERRS-C-001.2', judge: /assertDaemonWarnLines/ },
  { site: 'restore skipped: not ready in time', file: 'src/engines/comfy-guard.errs-restore.test.ts', criterion: 'ERRS-C-001.3', judge: /assertDaemonWarnLines/ },
  { site: 'restore skipped: different model', file: 'src/engines/comfy-guard.errs-restore.test.ts', criterion: 'ERRS-C-001.4', judge: /assertDaemonWarnLines/ },
  { site: 'restore skipped: engine address unknown', file: 'src/engines/comfy-guard.errs-restore.test.ts', criterion: 'ERRS-C-001.10', judge: /assertDaemonWarnLines/ },
  { site: 'restore request', file: 'src/engines/comfy-guard.errs-restore.test.ts', criterion: 'ERRS-C-001.7', judge: /assertDaemonWarnLines/ },
  { site: 'bus subscriber', file: 'src/events/bus.errs.test.ts', criterion: 'ERRS-C-002.2', judge: /assertDaemonWarnLines/ },
  { site: 'stream keep-alive write', file: 'src/events/events-routes.errs.test.ts', criterion: 'ERRS-C-003.2', judge: /assertDaemonWarnLines/ },
  { site: 'stream key write', file: 'src/events/events-routes.errs.test.ts', criterion: 'ERRS-C-003.3', judge: /assertDaemonWarnLines/ },
  { site: 'engine restart', file: 'src/services/engine-lifecycle.errs.test.ts', criterion: 'ERRS-C-004.3', judge: /assertDaemonWarnLines/ },
  { site: "janitor's unreadable row", file: 'src/chat/attachment-janitor.errs.test.ts', criterion: 'ERRS-C-005.2', judge: /assertDaemonWarnLines/ },
  { site: 'delete flush', file: 'src/media/test/errs-forward-delete.characterisation.test.ts', criterion: 'ERRS-C-006.3', judge: /assertDaemonWarnLines/ },
  { site: 'delete the host refuses', file: 'src/media/test/errs-forward-delete.test.ts', criterion: 'ERRS-C-016.5', judge: /assertDaemonWarnLines/ },
  { site: 'relay write', file: 'src/media/test/errs-media-relay.test.ts', criterion: 'ERRS-C-007.2', judge: /assertDaemonWarnLines/ },
  { site: 'relay snapshot', file: 'src/media/test/errs-media-relay.test.ts', criterion: 'ERRS-C-007.3', judge: /assertDaemonWarnLines/ },
  { site: 'relay hard bound', file: 'src/media/test/errs-media-relay.test.ts', criterion: 'ERRS-C-007.7', judge: /assertDaemonWarnLines/ },
  { site: "import's model read", file: 'web/src/media/gallery/transfer/errs-chat-import.test.tsx', criterion: 'ERRS-C-008.4', judge: /judgeConsole/ },
  { site: 'first failed stream open', file: 'src/media/test/errs-forward-link-state.test.ts', criterion: 'ERRS-C-011.3', judge: /assertDaemonWarnLines/ },
  { site: 'config tightening', file: 'src/config/config.errs-load.test.ts', criterion: 'ERRS-C-012.1', judge: /assertDaemonWarnLines/ },
  { site: 'config temp removal', file: 'src/config/config.errs-load.test.ts', criterion: 'ERRS-C-012.2', judge: /assertDaemonWarnLines/ },
  { site: 'config reset of a value that is not an object', file: 'src/config/config.errs-load.test.ts', criterion: 'ERRS-C-017', judge: /brokenBackups/ },
]

test('ERRS-C-101.1 every in-scope warn-line site has a test that forces its failure and judges the captured lines with errs_warn_lines', () => {
  const missing: string[] = []
  for (const site of SITES) {
    let text = ''
    try {
      text = readFileSync(join(TURBOLLM, site.file), 'utf8')
    } catch {
      missing.push(`${site.site}: ${site.file} does not exist`)
      continue
    }
    if (!text.includes(site.criterion)) missing.push(`${site.site}: ${site.file} has no test named ${site.criterion}`)
    if (!site.judge.test(text)) missing.push(`${site.site}: ${site.file} does not judge the captured lines`)
  }
  assert.deepEqual(missing, [])
})

test('ERRS-C-101.2 the forcing tests judge their lines with the planted secrets forbidden', () => {
  for (const secret of PLANTED_TEXTS) {
    const capture = capturedLines([
      { stream: 'stdout', level: 'log', text: `[comfy-guard] reloading ${secret}.` },
      { stream: 'stderr', level: 'warn', text: '[comfy-guard] prompt-cache restore skipped: the engine failed' },
    ])
    const siteRule = { count: 1, names: ['comfy-guard', 'restore skipped'], forbidden: ['errs-site-token'], forbiddenInSiteLines: ['errs-model-7c1a'] }
    assert.throws(() => assertDaemonWarnLines(capture, 'privacy', siteRule), /leak/, `${secret} in a line around the site fails even when a test adds its own forbidden texts`)
  }
  const unforbidding = SITES.filter((site) => /forbidden: \[\]/.test(readFileSync(join(TURBOLLM, site.file), 'utf8')))
  assert.deepEqual(unforbidding.map((s) => s.file), [], 'no forcing test drops the planted secrets')
})

function capturedLines(entries: readonly Omit<LogEntry, 'at'>[]): LogCapture {
  const captured = entries.map((entry) => ({ ...entry, at: 0 }))
  return { entries: captured, lines: captured.map((entry) => entry.text), restore: () => {} }
}

/** Test files of this feature (named errs), and its helpers. */
function featureFiles(dir: string, found: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) featureFiles(path, found)
    else if (/errs/.test(relative(TURBOLLM, path)) && /\.tsx?$/.test(name)) found.push(path)
  }
  return found
}

test('ERRS-W-001.3 the daemon lines are observed through the one shared capture, which records stream and level, and no second capture is added', () => {
  const capture = captureDaemonLog()
  try {
    console.warn('errs capture warn')
    console.error('errs capture error')
    console.log('errs capture log')
  } finally {
    capture.restore()
  }
  const seen = capture.entries.filter((e) => e.text.includes('errs capture')).map((e) => [e.stream, e.level, e.text.trim()])
  assert.deepEqual(seen, [
    ['stderr', 'warn', 'errs capture warn'],
    ['stderr', 'error', 'errs capture error'],
    ['stdout', 'log', 'errs capture log'],
  ])
  const daemonSide = featureFiles(join(TURBOLLM, 'src'))
  const second = daemonSide.filter((path) => /process\.(stderr|stdout)\.write\s*=|console\.(warn|error|log)\s*=/.test(readFileSync(path, 'utf8')))
  assert.deepEqual(second.map((p) => relative(TURBOLLM, p)), [], 'no daemon-side test of this feature captures lines itself')
})
