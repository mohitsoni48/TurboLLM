// The host paths in what a sandbox run prints (GitHub #52). Sandboxed code can read where the sandbox runs from:
// Deno.execPath(), Deno.cwd(), Deno.args, Deno.mainModule and process.cwd() name those folders, and every JavaScript
// stack trace names the files it passed through. They sit under the user's home folder (~/.turbollm/runtimes/sandbox,
// and wherever npm put TurboLLM itself), so they carry the user's account name. The runtime has to read its own
// files, so it has to know where they are: hiding a few of those routes would leave the rest, stack traces always.
//
// So the paths are replaced where a run's text leaves the sandbox (SandboxProcess), whichever route printed them:
// what the model and the chat see is `<sandbox>/pyodide-0.29.5/pyodide.asm.js`, not the folder it is in. That stops
// the paths a traceback or a stray print would show. It is not a wall against code that means to get them out: code
// can encode a path before printing it. The sandbox has no network, so what it prints reaches only this machine's
// model and the user; the wall is Deno's permissions (sandbox-process.ts denoArgs). Files a run writes are never
// changed: they are the user's data.
import { realpathSync } from 'node:fs'

/** A folder to hide, and what stands in for it. */
export interface HostRoot {
  path: string
  as: string
}

/** Every way a run may print `path`: as given and as the OS resolves it (a symlinked home, macOS's /var that is
 *  /private/var), with either slash, with Windows backslashes doubled as Python's repr() shows them, and as the file:
 *  URL a module or stack trace names, raw or percent-encoded (a space in an account name is %20 there). */
export function pathForms(path: string, platform: NodeJS.Platform = process.platform): string[] {
  const win = platform === 'win32'
  const bases = new Set([path.replace(/[\\/]+$/, '')])
  try {
    bases.add(realpathSync.native(path).replace(/[\\/]+$/, ''))
  } catch {
    // Not there (yet): the path as given still covers it.
  }
  const forms = new Set<string>()
  for (const base of bases) {
    if (!base) continue
    const slashed = win ? base.replace(/\\/g, '/') : base
    forms.add(base)
    forms.add(slashed)
    if (win) forms.add(base.replace(/\\/g, '\\\\'))
    const url = win ? `file:///${slashed}` : `file://${slashed}`
    forms.add(url)
    forms.add(encodeURI(url))
  }
  return [...forms]
}

/** A function that replaces each root's every form (pathForms) with its stand-in. The longest form is tried first, so
 *  the sandbox's folder wins over the home folder it is in. A form only matches as a whole path: `/home/dev` is not
 *  taken out of `/home/devops`, nor out of `/data/home/dev`. Letter case is ignored on Windows, where C:\Users and
 *  c:\users are one folder. A folder one level from the top (`/`, `/tmp`, `/root`, `C:\`) is never one to hide: it
 *  names no account, and code in the sandbox prints paths like it (/tmp is a folder there too). */
export function hostPathScrubber(roots: HostRoot[], platform: NodeJS.Platform = process.platform): (text: string) => string {
  const win = platform === 'win32'
  const key = (s: string) => (win ? s.toLowerCase() : s)
  const by = new Map<string, string>()
  const spellings = new Set<string>()
  for (const root of roots) {
    if (depth(root.path) < 2) continue
    for (const form of pathForms(root.path, platform)) {
      if (by.has(key(form))) continue
      by.set(key(form), root.as)
      // Both spellings go in the pattern: the `i` flag folds case a character at a time, so a letter whose lower case
      // is longer (the Turkish İ is i plus a dot above) matches neither spelling from the other.
      spellings.add(form)
      spellings.add(key(form))
    }
  }
  if (by.size === 0) return (text) => text
  const forms = [...spellings].sort((a, b) => b.length - a.length)
  // Not straight after a letter, digit, underscore, dot or hyphen, so a path that only ends with the folder's is left
  // alone; a slash may come before it (\\?\C:\Users\dev). Followed by anything but a letter, digit or underscore: a
  // path at the end of a sentence ("in C:\Users\dev.") is still a path, and a rarer `/home/dev-old` becoming `~-old`
  // shows nothing it should not.
  const pattern = wholePathPattern(forms.map(escapeRegExp).join('|'), win ? 'giu' : 'gu')
  return (text) => text.replace(pattern, (found) => by.get(key(found)) ?? found)
}

/** Unicode-aware, so a path in curly quotes (“/home/dev”) is still hidden. Android's embedded Node has no full ICU and
 *  rejects \p{...}: it must be built inside a try (the Android release check enforces that), with ASCII boundaries
 *  as the fallback. */
function wholePathPattern(alternation: string, flags: string): RegExp {
  try {
    return new RegExp(`(?<![\\p{L}\\p{N}_.-])(?:${alternation})(?![\\p{L}\\p{N}_])`, flags)
  } catch {
    return new RegExp(`(?<![A-Za-z0-9_.-])(?:${alternation})(?![A-Za-z0-9_])`, flags)
  }
}

/** How many folders down `path` is, a Windows drive not counted: `/home/dev` and `C:\Users\dev` are 2. */
function depth(path: string): number {
  return path.split(/[\\/]+/).filter((s) => s && !/^[A-Za-z]:$/.test(s)).length
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
