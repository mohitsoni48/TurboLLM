// Where a download lands: names compared as the file system compares them, subfolders that cannot leave the model
// folder (on paper or through a link), and which volume a folder is on.
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { DownloadError } from './download-types'

/** The key a live-row index holds a dest under: the name as {@link sameDest} compares it. */
export function destKey(dest: string): string {
  return foldsCase(dest) ? dest.toLowerCase() : dest
}

/** True when two destinations name one file on this platform's file system. Windows and (by default) macOS ignore
 *  letter case, and Hugging Face serves a repo id in any casing, so a pasted URL can build a dest that differs from a
 *  live row's only in case yet opens the same .part. On Android only shared storage ignores case. The platform is read
 *  per call, so a test can stand in for another one. */
export function sameDest(a: string, b: string): boolean {
  return foldsCase(a) ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** Whether {@link sameDest} ignores letter case comparing against the dest `a`. */
export function foldsCase(a: string): boolean {
  if (process.platform === 'win32' || process.platform === 'darwin') return true
  return process.platform === 'android' && onAndroidSharedStorage(a)
}

/** Android's shared storage (/sdcard, /storage, and Termux's ~/storage links to them) ignores letter case, while
 *  app-private storage does not. The rule is by path, with no file system probe. */
function onAndroidSharedStorage(path: string): boolean {
  if (path.startsWith('/sdcard/') || path.startsWith('/storage/')) return true
  let home: string
  try {
    home = homedir()
  } catch {
    return false // os.homedir() throws when neither HOME nor the user database names one
  }
  return !!home && path.startsWith(`${join(home, 'storage')}/`)
}

/** The subdir a caller asked for, reduced to a relative path that cannot leave the model folder. */
export function safeRelativeSubdir(subdir: string | undefined): string {
  return repoSubdir((subdir ?? '').trim())
}

/** An HF repo id (`owner/name`) or subdir as a relative path: forward slashes, no absolute, `.` or `..` segments. */
export function repoSubdir(repo: string): string {
  return repo
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..')
    .join('/')
}

/** Throws unless `destDir`, a folder below the model folder `dir`, is inside it on disk as well: mkdirSync and the
 *  .part write follow a folder link, so a link to a folder outside would otherwise receive the file. Each path's
 *  nearest existing part is resolved. Run before mkdirSync, which would otherwise make the folders out there first. */
export function assertInsideModelDir(dir: string, destDir: string): void {
  let rel: string
  try {
    rel = relative(realOfNearest(dir), realOfNearest(destDir))
  } catch (e) {
    // A folder that cannot be resolved proves nothing about being inside, so it is refused with its own fs error.
    const fsErr = e as NodeJS.ErrnoException
    const message = String(fsErr.message ?? e)
    const detail = fsErr.code && !message.startsWith(fsErr.code) ? `${fsErr.code}: ${message}` : message
    throw new Error(`The download folder could not be checked: ${detail}`)
  }
  if (rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) return
  throw new DownloadError('invalid_request', 'The download folder leads out of the model folder through a link.')
}

/** `p` with its nearest existing part resolved to its real path and the missing rest appended. */
function realOfNearest(p: string): string {
  let cur = resolve(p)
  const rest: string[] = []
  for (;;) {
    try {
      lstatSync(cur)
      break
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      const parent = dirname(cur)
      if ((code !== 'ENOENT' && code !== 'ENOTDIR') || parent === cur) throw e
      rest.unshift(basename(cur))
      cur = parent
    }
  }
  return join(realpathSync(cur), ...rest)
}

/** Which volume `path` is on: the device id of the nearest ancestor that exists, else the drive root, so two folders on
 *  one Windows drive still compare equal. */
export function volumeOf(path: string): string {
  let current = resolve(path)
  for (;;) {
    const dev = deviceOf(current)
    if (dev) return String(dev)
    const parent = dirname(current)
    if (parent === current) return parse(current).root.toLowerCase()
    current = parent
  }
}

function deviceOf(path: string): number | undefined {
  try {
    return statSync(path).dev
  } catch {
    return undefined // not there yet (or not readable): its parent decides
  }
}

/** The length of the .part of `dest`, or 0 when there is none or it cannot be read. */
export function partSizeOf(dest: string): number {
  try {
    return statSync(`${dest}.part`, { throwIfNoEntry: false })?.size ?? 0
  } catch {
    return 0 // unreadable: counted as nothing received, as a missing one is
  }
}
