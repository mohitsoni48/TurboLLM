// QA fixture (phase L): runs the WSL strategy's real stdin payload and real kill scripts against real processes in a
// Linux container, standing in for the distro side of wsl.exe. A passing run means "Linux-side kill verified in
// Docker" and nothing more: wsl.exe's own launch (-d, --cd, path translation, UNC repos) and the Windows-side kill
// of wsl.exe are not exercised here and still need a check by hand on a machine with a WSL distro.
//
//   node node_modules/tsx/dist/cli.mjs scripts/qa/wsl-linux-kill.docker.ts [--dry-run] [--image <name>]

import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { wslStdinPayload } from '../../src/code/shells/launch-wsl'
import {
  _setWslRunner,
  KILL_TOKEN_RE,
  killWslGroup,
  newKillToken,
  registerWslGroup,
  releaseAllWslScopes,
  releaseWslScope,
  scopePrefix,
} from '../../src/code/shells/wsl-reaper'

const CONTAINER = 'turbollm-wsl-kill-qa'
const DEFAULT_IMAGE = 'ubuntu:24.04'
const DISTRO = 'qa'
const SETTLE_MS = 2000
const LONG_SESSION_COMMANDS = 70
const WSL_EXEC_CLIENT = ['setsid', '-w', 'bash', '-s']
const GROUP_LEADER_CLIENT = ['setsid', '-w', 'sh', '-c', 'exec setsid -w bash -s']
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '')

interface Options {
  dryRun: boolean
  image: string
}

interface Step {
  name: string
  payloads: string[]
  run(): Promise<void>
}

await main(parseOptions(process.argv.slice(2)))

async function main(options: Options): Promise<void> {
  const steps = buildSteps()
  if (options.dryRun) return printDryRun(options, steps)
  process.exitCode = (await runAgainstContainer(options, steps)) ? 0 : 1
}

function parseOptions(argv: string[]): Options {
  const imageAt = argv.indexOf('--image')
  const image = imageAt >= 0 ? argv[imageAt + 1] : DEFAULT_IMAGE
  if (!image || image.startsWith('--')) throw new Error('--image needs an image name, for example ubuntu:24.04')
  return { dryRun: argv.includes('--dry-run'), image }
}

function buildSteps(): Step[] {
  return [
    abortStep(),
    archiveStep(),
    shutdownStep(),
    longSessionStep(),
    stdinReadingStep(),
    exitCodeStep(),
    groupLeaderExitCodeStep(),
  ]
}

function abortStep(): Step {
  const token = mintToken('code-session:qa-abort')
  const payload = wslStdinPayload('sleep 601 & nohup sleep 602 >/dev/null 2>&1 & setsid sleep 603 & sleep 604', token)
  return {
    name: 'abort: the group kill plus token sweep ends the whole tree after the client is killed',
    payloads: [payload],
    async run() {
      const client = startExecClient(payload)
      await delay(1000)
      killClient(client)
      await killWslGroup(DISTRO, token)
      await expectEventually(async () => !(await anyAlive(/sleep 60[1-4]/)), 'a sleep 60x survived the kill')
    },
  }
}

function archiveStep(): Step {
  const token = mintToken('code-session:qa')
  const payload = wslStdinPayload('sleep 701 & setsid sleep 702 & echo started', token)
  return {
    name: 'archive/delete: releasing a session scope ends what its finished command left running',
    payloads: [payload],
    async run() {
      await runToMarker(payload, 'started')
      registerWslGroup('code-session:qa', DISTRO)
      await expectEventually(() => allAlive([/sleep 701/, /sleep 702/]), 'the leftovers never started')
      await releaseWslScope('code-session:qa')
      await expectEventually(async () => !(await anyAlive(/sleep 70[12]/)), 'a sleep 70x survived the release')
    },
  }
}

function shutdownStep(): Step {
  const first = mintToken('code-session:qa-1')
  const second = mintToken('code-session:qa-2')
  const payloads = [
    wslStdinPayload('sleep 801 & setsid sleep 802 & echo started', first),
    wslStdinPayload('sleep 811 & setsid sleep 812 & echo started', second),
  ]
  return {
    name: 'shutdown: releasing every scope ends the leftovers of each',
    payloads,
    async run() {
      await runToMarker(payloads[0], 'started')
      await runToMarker(payloads[1], 'started')
      registerWslGroup('code-session:qa-1', DISTRO)
      registerWslGroup('code-session:qa-2', DISTRO)
      await expectEventually(() => allAlive([/sleep 801/, /sleep 802/, /sleep 811/, /sleep 812/]), 'leftovers missing')
      await releaseAllWslScopes()
      await expectEventually(async () => !(await anyAlive(/sleep 8[01][12]/)), 'a sleep 8xx survived the release')
    },
  }
}

/** The release finds an early command's leftover by the scope prefix, however many commands came after it. */
function longSessionStep(): Step {
  const scope = 'code-session:qa-long'
  const leaving = wslStdinPayload('nohup sleep 901 >/dev/null 2>&1 & echo started', mintToken(scope))
  const ordinary = () => wslStdinPayload('echo ok', mintToken(scope))
  return {
    name: `long session: a leftover of the first command is still released after ${LONG_SESSION_COMMANDS} more commands`,
    payloads: [leaving, ordinary()],
    async run() {
      await runToMarker(leaving, 'started')
      registerWslGroup(scope, DISTRO)
      for (let i = 0; i < LONG_SESSION_COMMANDS; i++) {
        await runToExit(ordinary())
        registerWslGroup(scope, DISTRO)
      }
      await expectEventually(() => allAlive([/sleep 901/]), 'the first command\'s leftover never started')
      await releaseWslScope(scope)
      await expectEventually(async () => !(await anyAlive(/sleep 901/)), 'sleep 901 survived the release')
    },
  }
}

function stdinReadingStep(): Step {
  const payload = wslStdinPayload('cat; echo after; exit 4', mintToken('code-session:qa-stdin'))
  return {
    name: 'a command that reads stdin gets /dev/null, the rest of the script still runs, and its exit code comes back',
    payloads: [payload],
    async run() {
      const { code, stdout } = await runToExit(payload)
      if (code !== 4 || !stdout.includes('after')) throw new Error(`exit ${code}, output ${JSON.stringify(stdout)}`)
    },
  }
}

function exitCodeStep(): Step {
  const payload = wslStdinPayload('exit 3', mintToken('code-session:qa-exit'))
  return {
    name: "a command's exit code comes back through setsid -w",
    payloads: [payload],
    async run() {
      const { code } = await runToExit(payload)
      if (code !== 3) throw new Error(`exit ${code}, expected 3`)
    },
  }
}

/** The outer setsid makes sh a group leader, so the inner setsid must fork: without -w it would answer 0 at once. */
function groupLeaderExitCodeStep(): Step {
  const payload = wslStdinPayload('exit 3', mintToken('code-session:qa-leader'))
  return {
    name: "a command's exit code comes back even when setsid has to fork (already a group leader)",
    payloads: [payload],
    async run() {
      const { code } = await runToExit(payload, GROUP_LEADER_CLIENT)
      if (code !== 3) throw new Error(`exit ${code}, expected 3`)
    },
  }
}

function mintToken(scope: string): string {
  const token = newKillToken(scope)
  if (!KILL_TOKEN_RE.test(token) || !token.startsWith(scopePrefix(scope))) {
    throw new Error(`newKillToken made an invalid token for ${scope}: ${token}`)
  }
  return token
}

async function runAgainstContainer(options: Options, steps: Step[]): Promise<boolean> {
  let allPassed = true
  _setWslRunner(dockerExecInsteadOfWsl)
  try {
    await docker(['rm', '-f', CONTAINER]).catch(() => undefined)
    await docker(startContainerArgs(options.image))
    for (const step of steps) allPassed = (await reportStep(step)) && allPassed
  } catch (err) {
    console.log(`FAIL  container setup: ${describeError(err)}`)
    allPassed = false
  } finally {
    _setWslRunner(null)
    await docker(['rm', '-f', CONTAINER]).catch((err) => console.log(`could not remove ${CONTAINER}: ${describeError(err)}`))
  }
  return allPassed
}

async function reportStep(step: Step): Promise<boolean> {
  try {
    await step.run()
    console.log(`PASS  ${step.name}`)
    return true
  } catch (err) {
    console.log(`FAIL  ${step.name}: ${describeError(err)}`)
    return false
  }
}

async function printDryRun(options: Options, steps: Step[]): Promise<void> {
  console.log('Dry run: nothing is started. Commands the real run would use:\n')
  console.log(`docker ${startContainerArgs(options.image).join(' ')}`)
  console.log(`docker ${execClientArgs().join(' ')}   (stand-in for wsl.exe -d <distro> --cd <path> --exec setsid -w bash -s)`)
  console.log(`docker rm -f ${CONTAINER}\n`)
  for (const step of steps) {
    console.log(`## ${step.name}`)
    for (const payload of step.payloads) console.log(`--- stdin payload ---\n${payload}`)
  }
  _setWslRunner(async (wslArgs) => console.log(`--- reaper call ---\ndocker ${toDockerExecArgs(wslArgs).join(' ')}`))
  try {
    await showReaperCalls()
  } finally {
    _setWslRunner(null)
  }
}

async function showReaperCalls(): Promise<void> {
  const token = mintToken('code-session:dry-run')
  console.log('\n## kill on Stop or timeout')
  await killWslGroup(DISTRO, token)
  console.log('\n## release of a session scope')
  registerWslGroup('code-session:dry-run', DISTRO)
  await releaseWslScope('code-session:dry-run')
}

function startContainerArgs(image: string): string[] {
  return ['run', '-d', '--rm', '--name', CONTAINER, '--network', 'none', '-v', `${REPO_ROOT}:/repo:ro`, image, 'sleep', '900']
}

function execClientArgs(client: string[] = WSL_EXEC_CLIENT): string[] {
  return ['exec', '-i', CONTAINER, ...client]
}

function toDockerExecArgs(wslArgs: string[]): string[] {
  const execAt = wslArgs.indexOf('--exec')
  if (wslArgs[0] !== '-d' || execAt < 0) throw new Error(`Unexpected wsl.exe argv: ${JSON.stringify(wslArgs)}`)
  return ['exec', CONTAINER, ...wslArgs.slice(execAt + 1)]
}

async function dockerExecInsteadOfWsl(wslArgs: string[]): Promise<void> {
  await docker(toDockerExecArgs(wslArgs))
}

function docker(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('docker', args, { timeout: 120_000, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) =>
      err ? reject(new Error(`docker ${args[0]} failed: ${stderr.trim() || err.message}`)) : resolve(stdout),
    )
  })
}

function startExecClient(payload: string, clientArgv: string[] = WSL_EXEC_CLIENT): ChildProcess {
  const client = spawn('docker', execClientArgs(clientArgv), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  client.stdin?.end(payload)
  return client
}

/** By the client's own PID only: the stand-in for the Windows-side kill of wsl.exe. */
function killClient(client: ChildProcess): void {
  if (client.exitCode === null && client.pid !== undefined) client.kill('SIGKILL')
}

/** Background jobs keep the client's stdout open, so a command that leaves them is "done" once it prints the marker. */
async function runToMarker(payload: string, marker: string): Promise<void> {
  const client = startExecClient(payload)
  try {
    await new Promise<void>((resolve, reject) => {
      let stdout = ''
      const timer = setTimeout(() => reject(new Error(`no "${marker}" within 10 s`)), 10_000)
      client.stdout?.on('data', (chunk) => {
        stdout += String(chunk)
        if (!stdout.includes(marker)) return
        clearTimeout(timer)
        resolve()
      })
    })
  } finally {
    killClient(client)
  }
}

async function runToExit(payload: string, clientArgv?: string[]): Promise<{ code: number | null; stdout: string }> {
  const client = startExecClient(payload, clientArgv)
  let stdout = ''
  client.stdout?.on('data', (chunk) => {
    stdout += String(chunk)
  })
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the command did not exit within 10 s')), 10_000)
      client.on('close', (exitCode) => {
        clearTimeout(timer)
        resolve(exitCode)
      })
    })
    return { code, stdout }
  } finally {
    killClient(client)
  }
}

/** /proc rather than ps: the base image need not ship procps. */
async function processCommandLines(): Promise<string[]> {
  const listing = await docker([
    'exec',
    CONTAINER,
    'sh',
    '-c',
    'for d in /proc/[0-9]*; do tr "\\0" " " <"$d/cmdline" 2>/dev/null; echo; done',
  ])
  return listing.split('\n')
}

async function anyAlive(pattern: RegExp): Promise<boolean> {
  return (await processCommandLines()).some((line) => pattern.test(line))
}

async function allAlive(patterns: RegExp[]): Promise<boolean> {
  const lines = await processCommandLines()
  return patterns.every((pattern) => lines.some((line) => pattern.test(line)))
}

async function expectEventually(condition: () => Promise<boolean>, failure: string): Promise<void> {
  const deadline = Date.now() + SETTLE_MS
  while (Date.now() < deadline) {
    if (await condition()) return
    await delay(100)
  }
  throw new Error(`${failure} (after ${SETTLE_MS / 1000} s)`)
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
