// The supported browsers installed on this machine. Unlike artifacts/screenshot.ts it takes no override from the
// environment: the agent's browser is one of these or none. Windows only for now; nothing is ever downloaded.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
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

export function createBrowserLocator(): BrowserLocator {
  return { installed: () => (process.platform === 'win32' ? windowsBrowsers() : []) }
}
