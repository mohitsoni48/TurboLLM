// The supported browsers installed on this machine. There is no environment override for the executable
// itself and nothing is ever downloaded. Linux uses known launcher names on the daemon's PATH.
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix } from 'node:path'
import type { BrowserId } from '../contract/computer'
import type { BrowserLocator, InstalledBrowser } from './ports'

const WINDOWS_PATHS: Record<BrowserId, string[]> = {
  chrome: ['Google', 'Chrome', 'Application', 'chrome.exe'],
  edge: ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
  chromium: ['Chromium', 'Application', 'chrome.exe'],
}

function windowsBrowsers(): InstalledBrowser[] {
  const bases = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
    .filter((base): base is string => !!base)
  return (Object.keys(WINDOWS_PATHS) as BrowserId[]).flatMap((id) => {
    const executable = bases.map((base) => join(base, ...WINDOWS_PATHS[id])).find((path) => existsSync(path))
    return executable ? [{ id, executable }] : []
  })
}

const POSIX_ORDER: BrowserId[] = ['chrome', 'chromium', 'edge']

const LINUX_NAMES: Record<BrowserId, string[]> = {
  chrome: ['google-chrome', 'google-chrome-stable'],
  chromium: ['chromium', 'chromium-browser'],
  edge: ['microsoft-edge', 'microsoft-edge-stable'],
}

const MAC_NAMES: Record<BrowserId, string> = {
  chrome: 'Google Chrome',
  chromium: 'Chromium',
  edge: 'Microsoft Edge',
}

function executableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

interface LocatorOptions {
  platform?: NodeJS.Platform
  path?: string
  home?: string
  isExecutable?: (path: string) => boolean
}

export function createBrowserLocator(options: LocatorOptions = {}): BrowserLocator {
  const platform = options.platform ?? process.platform
  const isExecutable = options.isExecutable ?? executableFile
  return {
    installed: () => {
      if (platform === 'win32') return windowsBrowsers()
      const candidates = (id: BrowserId): string[] => {
        if (platform === 'linux') {
          const dirs = (options.path ?? process.env.PATH ?? '').split(':').filter(posix.isAbsolute)
          return dirs.flatMap((dir) => LINUX_NAMES[id].map((name) => posix.join(dir, name)))
        }
        if (platform === 'darwin') {
          const home = options.home ?? homedir()
          const dirs = ['/Applications', ...(posix.isAbsolute(home) ? [posix.join(home, 'Applications')] : [])]
          const name = MAC_NAMES[id]
          return dirs.map((dir) => posix.join(dir, `${name}.app`, 'Contents', 'MacOS', name))
        }
        return []
      }
      return POSIX_ORDER.flatMap((id) => {
        const executable = candidates(id).find(isExecutable)
        return executable ? [{ id, executable }] : []
      })
    },
  }
}
