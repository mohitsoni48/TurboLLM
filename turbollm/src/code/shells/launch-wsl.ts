import os from 'node:os'
import { WSL_DISTRO_RE } from './shell-ref'
import type { ResolvedShell, ShellLaunchSpec } from './types'
import { KILL_TOKEN_RE, newKillToken } from './wsl-reaper'

// What this file hands wsl.exe is pinned by unit tests, and the Linux side of it (the stdin script, setsid, the kill
// scripts) can be exercised in a Linux container. wsl.exe's own launch (-d, --cd, path translation, UNC repos) and
// the Windows-side kill of wsl.exe still need a check by hand on a machine with a WSL distro.

/** The command goes over stdin, never on the argv, so nothing in it is ever parsed by wsl.exe or Windows. */
export function createWslLaunchSpec(shell: ResolvedShell, mintToken: () => string = newKillToken): ShellLaunchSpec {
  const distro = requireDistro(shell.distro)
  return {
    ref: shell.ref,
    family: 'wsl',
    build(command, cwd) {
      const token = mintToken()
      return {
        program: shell.program,
        args: wslLaunchArgs(distro, cwd),
        stdinPayload: wslStdinPayload(command, token),
        env: { WSLENV: wslGitConfigWslenv(process.env) },
        spawnCwd: os.tmpdir(),
        killToken: token,
      }
    },
    describe: { label: `WSL: ${distro}`, os: 'Linux', pathStyle: 'linux' },
  }
}

/** `--cd` translates the Windows folder (drive or \\wsl.localhost UNC) to the Linux one; setsid gives a new group. */
export function wslLaunchArgs(distro: string, winCwd: string): string[] {
  return ['-d', requireDistro(distro), '--cd', winCwd, '--exec', 'setsid', 'bash', '-s']
}

/** The token export tags every descendant; the pidfile names the group; `</dev/null` keeps a command that reads stdin
 *  from swallowing the rest of the script. */
export function wslStdinPayload(command: string, token: string): string {
  const checked = requireToken(token)
  return (
    `export TURBOLLM_CMD_TOKEN=${checked}\n` +
    `printf %s "$$" >/tmp/.turbollm-cmd-${checked}\n` +
    `{\n${command}\n} </dev/null\n`
  )
}

/** robust-bash applies withForegroundGitGc (util/git-gc.ts) after merging the spec's env, so the names forwarded here
 *  follow its numbering: every entry up to the two it appends, so the count git sees in Linux matches the keys. */
export function wslGitConfigWslenv(env: NodeJS.ProcessEnv): string {
  const forwarded = ['GIT_CONFIG_COUNT/u']
  const entryCount = existingGitConfigCount(env) + 2
  for (let i = 0; i < entryCount; i++) forwarded.push(`GIT_CONFIG_KEY_${i}/u`, `GIT_CONFIG_VALUE_${i}/u`)
  return [env.WSLENV, ...forwarded].filter(Boolean).join(':')
}

function existingGitConfigCount(env: NodeJS.ProcessEnv): number {
  const count = Number(env.GIT_CONFIG_COUNT)
  return Number.isInteger(count) && count > 0 ? count : 0
}

function requireDistro(distro: string | undefined): string {
  if (distro === undefined || !WSL_DISTRO_RE.test(distro)) throw new Error(`Not a WSL distribution name: "${distro}"`)
  return distro
}

function requireToken(token: string): string {
  if (!KILL_TOKEN_RE.test(token)) throw new Error('Internal error: a WSL kill token must be 16 hex digits.')
  return token
}
