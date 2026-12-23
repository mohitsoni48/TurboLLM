// Whether the browsers a test starts have windows. None has one unless TURBOLLM_TEST_VISIBLE_BROWSER=1.
import { ChildProcess } from 'node:child_process'

export const visibleBrowsers = (): boolean => process.env.TURBOLLM_TEST_VISIBLE_BROWSER === '1'

/** Arguments to add to a browser a test starts. */
export const windowArgs = (): string[] => (visibleBrowsers() ? [] : ['--headless=new'])

/** The `skip` of a test that is about a window itself. */
export const needsWindow = (why: string): string | false =>
  visibleBrowsers() ? false : `needs a visible window (set TURBOLLM_TEST_VISIBLE_BROWSER=1): ${why}`

type Spawn = (this: ChildProcess, options: { args: string[] }) => unknown

/** Adds `windowArgs()` to every controlled browser this process starts, for a test on a real daemon: the daemon builds
 *  its own launcher, and replacing that would leave its wiring to the proxy untested. */
export function hideDaemonBrowserWindows(): void {
  const proto = ChildProcess.prototype as unknown as { spawn: Spawn }
  const spawn = proto.spawn
  proto.spawn = function (options) {
    const controlled = options.args.includes('--remote-debugging-pipe')
    return spawn.call(this, controlled ? { ...options, args: [...options.args, ...windowArgs()] } : options)
  }
}
