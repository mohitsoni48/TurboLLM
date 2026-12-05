import path from 'node:path'
import type { ValidateShellResponse } from '../../contract/code-shells'
import { checkCustomShellPathShape } from './shell-ref'
import type { DetectIO, ResolvedShell } from './types'

type CustomPathRefusal = Extract<ValidateShellResponse, { ok: false }>
export type CustomPathResult = { ok: true; option: ResolvedShell } | CustomPathRefusal

/** Validates a user-supplied shell path in full (architecture 3.3): its shape, then that it is an existing file, and
 *  executable on POSIX. The path is taken exactly as given (the route trims), and the ref keeps it as given too: the
 *  realpath is only shown as the detail. Nothing is spawned. */
export async function validateCustomShellPath(p: string, io: DetectIO): Promise<CustomPathResult> {
  const shape = checkCustomShellPathShape(p, io.platform)
  if (!shape.ok) return shape
  const refusal = await fileRefusal(p, io)
  if (refusal) return refusal
  const pathFlavour = io.platform === 'win32' ? path.win32 : path.posix
  const option: ResolvedShell = {
    ref: `custom:${p}`,
    label: `${pathFlavour.basename(p)} (custom)`,
    family: shape.family,
    os: osOf(io.platform),
    detail: (await io.realpath(p)) ?? p,
    program: p,
  }
  return { ok: true, option }
}

async function fileRefusal(p: string, io: DetectIO): Promise<CustomPathRefusal | null> {
  const stat = await io.stat(p)
  if (!stat) return refuse('not_found', 'No file exists at that path.')
  if (!stat.isFile()) return refuse('not_a_file', 'That path is a folder, not a shell program.')
  if (io.platform !== 'win32' && !(await io.access(p))) {
    return refuse('not_executable', 'That file is not executable. Give it execute permission first.')
  }
  return null
}

function osOf(platform: NodeJS.Platform): ResolvedShell['os'] {
  if (platform === 'win32') return 'Windows'
  return platform === 'darwin' ? 'macOS' : 'Linux'
}

function refuse(code: CustomPathRefusal['code'], message: string): CustomPathRefusal {
  return { ok: false, code, message }
}
