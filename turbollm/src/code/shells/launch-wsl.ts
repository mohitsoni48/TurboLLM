import type { ResolvedShell, ShellLaunchSpec } from './types'

/** Placeholder until Lane B (task B-1) replaces this file with the WSL strategy. */
export function createWslLaunchSpec(_shell: ResolvedShell): ShellLaunchSpec {
  throw new Error('WSL launch not implemented')
}
