import assert from 'node:assert/strict'
import { constants } from 'node:fs'
import { access, chmod, realpath, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { tmpDir } from '../../test-support/tmp'
import { AUTO_OPTION, createShellCatalog, shellNotAvailableMessage } from './catalog'
import type { DetectIO } from './types'

const ETC_SHELLS = '/bin/sh\n/bin/bash\n/usr/bin/zsh\n'
const SHELL_FILE = process.platform === 'win32' ? 'bash.exe' : 'bash'

interface FakeLinux {
  io: Partial<DetectIO>
  detections: () => number
  advance: (ms: number) => void
  release: () => void
}

/** A Linux machine whose /etc/shells reads are counted (one per detection), on a clock the test moves. With `held`,
 *  each read waits until release() is called. */
function fakeLinux(opts: { held?: boolean } = {}): FakeLinux {
  let clock = 1_000
  let reads = 0
  let releaseRead: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    releaseRead = resolve
  })
  return {
    detections: () => reads,
    advance: (ms) => {
      clock += ms
    },
    release: () => releaseRead(),
    io: {
      platform: 'linux',
      env: { SHELL: '/bin/bash' },
      readFile: async (p) => {
        if (p !== '/etc/shells') return null
        reads++
        if (opts.held) await gate
        return ETC_SHELLS
      },
      access: async () => true,
      realpath: async (p) => p,
      now: () => clock,
    },
  }
}

/** A Windows machine with wsl.exe and `distros`, whose registry query for them is counted, on a clock the test
 *  moves. registryTimesOut() makes every later query run out of time. */
function fakeWindowsWithWsl(opts: { registryTimedOut: boolean; distros?: string[] }) {
  const wslExe = 'E:\\Windows\\System32\\wsl.exe'
  let queries = 0
  let clock = 1_000
  let timedOut = opts.registryTimedOut
  const lxss = (opts.distros ?? []).map((name) => `    DistributionName    REG_SZ    ${name}`).join('\r\n')
  const io: Partial<DetectIO> = {
    platform: 'win32',
    env: { SystemRoot: 'E:\\Windows' },
    exists: async (p) => p === wslExe,
    stat: async () => null,
    resolveExecutable: () => null,
    regQuery: async () => {
      queries++
      return timedOut ? { stdout: null, timedOut: true } : { stdout: lxss, timedOut: false }
    },
    now: () => clock,
  }
  return {
    io,
    registryQueries: () => queries,
    advance: (ms: number) => {
      clock += ms
    },
    registryTimesOut: () => {
      timedOut = true
    },
  }
}

function realFsIO(): Partial<DetectIO> {
  return {
    platform: process.platform,
    stat: (p) => stat(p).catch(() => null),
    access: (p) =>
      access(p, constants.X_OK).then(
        () => true,
        () => false,
      ),
    realpath: (p) => realpath(p).catch(() => null),
  }
}

test('list starts with Automatic, then the detected shells', async () => {
  const machine = fakeLinux()
  const { shells } = await createShellCatalog(machine.io).list()
  assert.deepEqual(
    shells.map((s) => s.ref),
    ['auto', 'posix:/bin/sh', 'posix:/bin/bash', 'posix:/usr/bin/zsh'],
  )
  assert.deepEqual(shells[0], { ...AUTO_OPTION, os: 'Linux' })
  assert.equal(AUTO_OPTION.label, 'Automatic (Git Bash / bash)')
  assert.equal(AUTO_OPTION.family, 'auto')
})

test('list sends only the wire fields, never the program or other launch details', async () => {
  const { shells } = await createShellCatalog(fakeLinux().io).list()
  for (const shell of shells) {
    assert.ok(!('program' in shell), `${shell.ref} has a program key`)
    for (const key of Object.keys(shell)) {
      assert.ok(['ref', 'label', 'family', 'os', 'detail', 'isLoginShell'].includes(key), `${shell.ref} has ${key}`)
    }
  }
})

test('a second list within 60 s reuses the detection, after 60 s it detects again', async () => {
  const machine = fakeLinux()
  const catalog = createShellCatalog(machine.io)
  await catalog.list()
  machine.advance(59_000)
  await catalog.list()
  assert.equal(machine.detections(), 1)
  machine.advance(2_000)
  await catalog.list()
  assert.equal(machine.detections(), 2)
})

test('refresh detects again even within 60 s', async () => {
  const machine = fakeLinux()
  const catalog = createShellCatalog(machine.io)
  await catalog.list()
  await catalog.list({ refresh: true })
  assert.equal(machine.detections(), 2)
})

test('two concurrent lists share one detection', async () => {
  const machine = fakeLinux({ held: true })
  const catalog = createShellCatalog(machine.io)
  const both = Promise.all([catalog.list(), catalog.list()])
  machine.release()
  const [first, second] = await both
  assert.equal(machine.detections(), 1)
  assert.deepEqual(first, second)
})

test('list does not throw when detection fails, and lists Automatic alone', async () => {
  const io: Partial<DetectIO> = {
    platform: 'linux',
    readFile: async () => {
      throw new Error('EIO')
    },
  }
  const { shells } = await createShellCatalog(io).list()
  assert.deepEqual(
    shells.map((s) => s.ref),
    ['auto'],
  )
})

test('an incomplete detection is not cached: a resolve after a 5 s backoff detects again', async () => {
  const machine = fakeWindowsWithWsl({ registryTimedOut: true })
  const catalog = createShellCatalog(machine.io)
  await catalog.resolve('wsl:Arch')
  machine.advance(5_001)
  await catalog.resolve('wsl:Arch')
  assert.equal(machine.registryQueries(), 2)
})

test('an incomplete detection is not re-run within its 5 s backoff', async () => {
  const machine = fakeWindowsWithWsl({ registryTimedOut: true })
  const catalog = createShellCatalog(machine.io)
  await catalog.resolve('wsl:Arch')
  machine.advance(4_000)
  await catalog.resolve('wsl:Arch')
  assert.equal(machine.registryQueries(), 1)
})

test('a stale complete detection answers a resolve when the detection after it times out', async () => {
  const machine = fakeWindowsWithWsl({ registryTimedOut: false, distros: ['Arch'] })
  const catalog = createShellCatalog(machine.io)
  assert.ok((await catalog.resolve('wsl:Arch')).ok)
  machine.advance(61_000)
  machine.registryTimesOut()
  const result = await catalog.resolve('wsl:Arch')
  assert.ok(result.ok, JSON.stringify(result))
  assert.equal(result.shell.distro, 'Arch')
  assert.equal(machine.registryQueries(), 2)
})

test('a timed-out detection with no complete one before it is a retryable refusal, never shell_unavailable', async () => {
  const machine = fakeWindowsWithWsl({ registryTimedOut: true })
  const result = await createShellCatalog(machine.io).resolve('wsl:Arch')
  assert.ok(!result.ok)
  assert.equal(result.code, 'shell_detection_incomplete')
  assert.equal(result.message, 'Shell detection timed out; try again.')
})

test('a complete detection is cached: the next resolve reuses it', async () => {
  const machine = fakeWindowsWithWsl({ registryTimedOut: false })
  const catalog = createShellCatalog(machine.io)
  await catalog.resolve('wsl:Arch')
  await catalog.resolve('wsl:Arch')
  assert.equal(machine.registryQueries(), 1)
})

test('a failed detection is logged and not cached', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  let reads = 0
  const io: Partial<DetectIO> = {
    platform: 'linux',
    readFile: async () => {
      reads++
      throw new Error('EIO')
    },
  }
  const catalog = createShellCatalog(io)
  await catalog.list()
  await catalog.list()
  assert.equal(reads, 2)
  assert.ok(warn.mock.calls.some((call) => String(call.arguments[0]).startsWith('[shells] detection failed')))
})

test('the message for a shell that is not here names its ref', () => {
  assert.equal(shellNotAvailableMessage('wsl:Gone'), 'The shell "wsl:Gone" is not available on this computer.')
})

test('resolve gives a launchable shell for a detected ref', async () => {
  const result = await createShellCatalog(fakeLinux().io).resolve('posix:/bin/bash')
  assert.ok(result.ok)
  assert.equal(result.shell.program, '/bin/bash')
  assert.equal(result.shell.isLoginShell, true)
})

test('resolve of auto gives Automatic with an empty program', async () => {
  const result = await createShellCatalog(fakeLinux().io).resolve('auto')
  assert.ok(result.ok)
  assert.equal(result.shell.ref, 'auto')
  assert.equal(result.shell.program, '')
})

test('resolve of a malformed ref is invalid input', async () => {
  const result = await createShellCatalog(fakeLinux().io).resolve('msys2:foo')
  assert.equal(!result.ok && result.code, 'invalid_input')
})

test('resolve of a shell that is not here is unavailable, naming it', async () => {
  const result = await createShellCatalog(fakeLinux().io).resolve('wsl:Gone')
  assert.ok(!result.ok)
  assert.equal(result.code, 'shell_unavailable')
  assert.equal(result.message, 'The shell "wsl:Gone" is not available on this computer.')
})

test('resolve refuses a posix path that is not in /etc/shells', async () => {
  const result = await createShellCatalog(fakeLinux().io).resolve('posix:/bin/evil')
  assert.equal(!result.ok && result.code, 'shell_unavailable')
})

test('resolve re-validates a custom shell on every call', async () => {
  const file = path.join(tmpDir('catalog-custom-'), SHELL_FILE)
  await writeFile(file, '#!/bin/sh\n')
  await chmod(file, 0o755)
  const catalog = createShellCatalog(realFsIO())
  const first = await catalog.resolve(`custom:${file}`)
  assert.ok(first.ok)
  assert.equal(first.shell.program, file)
  await rm(file)
  const second = await catalog.resolve(`custom:${file}`)
  assert.ok(!second.ok)
  assert.equal(second.code, 'shell_unavailable')
  assert.equal(second.message, 'No file exists at that path.')
})

test('validateCustom answers with the wire option only', async () => {
  const file = path.join(tmpDir('catalog-custom-'), SHELL_FILE)
  await writeFile(file, '#!/bin/sh\n')
  await chmod(file, 0o755)
  const result = await createShellCatalog(realFsIO()).validateCustom(file)
  assert.ok(result.ok)
  assert.equal(result.option.ref, `custom:${file}`)
  assert.ok(!('program' in result.option))
})

test('validateCustom passes a refusal through', async () => {
  const result = await createShellCatalog(realFsIO()).validateCustom('relative/bash')
  assert.deepEqual(result.ok ? null : result.code, 'not_absolute')
})

test('cachedLabel never starts a detection and knows nothing before one', () => {
  const machine = fakeLinux()
  const catalog = createShellCatalog(machine.io)
  assert.equal(catalog.cachedLabel('git-bash'), undefined)
  assert.equal(catalog.cachedLabel('posix:/bin/bash'), undefined)
  assert.equal(machine.detections(), 0)
})

test('cachedLabel names Automatic, custom shells by file name, and detected shells by label', async () => {
  const catalog = createShellCatalog(fakeLinux().io)
  assert.equal(catalog.cachedLabel('auto'), 'Automatic')
  assert.equal(catalog.cachedLabel('custom:/opt/tools/zsh'), 'zsh')
  await catalog.list()
  assert.equal(catalog.cachedLabel('posix:/bin/bash'), 'bash (/bin/bash)')
})
