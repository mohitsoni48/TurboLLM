import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AUTO_LAUNCH } from './launch-auto'
import { ShellDetectionIncompleteError, ShellUnavailableError, resolveSessionShell, sessionShellError } from './resolve-session'
import type { ResolveResult, ResolvedShell, ShellCatalogPort } from './types'

const GIT_BASH: ResolvedShell = {
  ref: 'git-bash',
  label: 'Git Bash',
  family: 'posix',
  os: 'Windows',
  program: 'C:\\Program Files\\Git\\bin\\bash.exe',
}

function fakeCatalog(answer: (ref: string) => ResolveResult, labels: Record<string, string> = {}) {
  const resolved: string[] = []
  const catalog: ShellCatalogPort = {
    list: async () => ({ shells: [] }),
    resolve: async (ref) => {
      resolved.push(ref)
      return answer(ref)
    },
    validateCustom: async () => ({ ok: false, code: 'not_found', message: 'no' }),
    cachedLabel: (ref) => labels[ref],
  }
  return { catalog, resolved }
}

const refuseAll = (): ResolveResult => ({ ok: false, code: 'shell_unavailable', message: 'gone' })

test('a run with no stored shell runs in Automatic without asking the catalog', async () => {
  const { catalog, resolved } = fakeCatalog(refuseAll)
  const r = await resolveSessionShell({ shells: catalog }, { shell: undefined })
  assert.deepEqual(r, { ok: true, spec: AUTO_LAUNCH })
  assert.equal(resolved.length, 0)
})

test("a run stored as 'auto' runs in Automatic without asking the catalog", async () => {
  const { catalog, resolved } = fakeCatalog(refuseAll)
  const r = await resolveSessionShell({ shells: catalog }, { shell: 'auto' })
  assert.deepEqual(r, { ok: true, spec: AUTO_LAUNCH })
  assert.equal(resolved.length, 0)
})

test('a resolvable shell gives that shell’s launch spec', async () => {
  const { catalog, resolved } = fakeCatalog(() => ({ ok: true, shell: GIT_BASH }))
  const r = await resolveSessionShell({ shells: catalog }, { shell: 'git-bash' })
  assert.equal(r.ok, true)
  assert.equal(r.ok && r.spec.ref, 'git-bash')
  assert.equal(r.ok && r.spec.family, 'posix')
  assert.deepEqual(resolved, ['git-bash'])
})

test('a shell that has gone is refused with a message naming it and the way out, never Automatic', async () => {
  const { catalog } = fakeCatalog(refuseAll, { 'wsl:Gone': 'WSL: Gone' })
  const r = await resolveSessionShell({ shells: catalog }, { shell: 'wsl:Gone' })
  assert.deepEqual(r, {
    ok: false,
    code: 'shell_unavailable',
    message:
      "This session's shell (WSL: Gone) is no longer available. Reinstall it, or fork the session and pick another shell for the fork.",
  })
})

test('an invalid stored ref is reported as unavailable, named by its ref', async () => {
  const { catalog } = fakeCatalog(() => ({ ok: false, code: 'invalid_input', message: 'bad' }))
  const r = await resolveSessionShell({ shells: catalog }, { shell: 'msys2:nope' })
  assert.equal(r.ok, false)
  assert.equal(!r.ok && r.code, 'shell_unavailable')
  assert.match(!r.ok ? r.message : '', /\(msys2:nope\) is no longer available/)
})

test('a detection that timed out is passed on as the retryable refusal, never as a gone shell', async () => {
  const { catalog } = fakeCatalog(() => ({ ok: false, code: 'shell_detection_incomplete', message: 'Shell detection timed out; try again.' }))
  const r = await resolveSessionShell({ shells: catalog }, { shell: 'wsl:Arch' })
  assert.deepEqual(r, { ok: false, code: 'shell_detection_incomplete', message: 'Shell detection timed out; try again.' })
})

test('sessionShellError turns each refusal into the error the run manager reports by its code', () => {
  const gone = sessionShellError({ code: 'shell_unavailable', message: 'gone' })
  assert.ok(gone instanceof ShellUnavailableError)
  const timedOut = sessionShellError({ code: 'shell_detection_incomplete', message: 'try again' })
  assert.ok(timedOut instanceof ShellDetectionIncompleteError)
  assert.equal(timedOut.code, 'shell_detection_incomplete')
  assert.equal(timedOut.message, 'try again')
})

test('with no catalog a chosen shell is unavailable', async () => {
  const r = await resolveSessionShell({}, { shell: 'git-bash' })
  assert.equal(r.ok, false)
  assert.equal(!r.ok && r.code, 'shell_unavailable')
  assert.match(!r.ok ? r.message : '', /\(git-bash\) is no longer available/)
})

test('ShellUnavailableError carries the shell_unavailable code and the message', () => {
  const e = new ShellUnavailableError('gone')
  assert.ok(e instanceof Error)
  assert.equal(e.code, 'shell_unavailable')
  assert.equal(e.message, 'gone')
})
