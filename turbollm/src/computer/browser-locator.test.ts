import assert from 'node:assert/strict'
import { posix } from 'node:path'
import { test } from 'node:test'
import { createBrowserLocator } from './browser-locator'

const { join } = posix

test('Linux finds executable browser launchers in Chrome, Chromium, Edge order', async () => {
  const bin = '/test/bin'
  const secondaryBin = '/test/secondary bin'
  const files = new Set([
    join(bin, 'google-chrome-stable'),
    join(secondaryBin, 'chromium-browser'),
    join(bin, 'microsoft-edge'),
    join(secondaryBin, 'google-chrome-stable'),
  ])
  const locator = createBrowserLocator({
    platform: 'linux', path: `${bin}:${secondaryBin}`, home: '/test/home',
    isExecutable: (file) => files.has(file),
  })
  assert.deepEqual(await locator.installed(), [
    { id: 'chrome', executable: join(bin, 'google-chrome-stable') },
    { id: 'chromium', executable: join(secondaryBin, 'chromium-browser') },
    { id: 'edge', executable: join(bin, 'microsoft-edge') },
  ])
})

test('Linux ignores empty and relative PATH entries', async () => {
  const lookedAt: string[] = []
  const locator = createBrowserLocator({
    platform: 'linux', path: ':.:bin:', home: '/test/home',
    isExecutable: (file) => { lookedAt.push(file); return true },
  })
  assert.deepEqual(await locator.installed(), [])
  assert.deepEqual(lookedAt, [])
})

test('macOS looks in system and user Applications, with Chrome, Chromium, Edge priority', async () => {
  const home = '/Users/test'
  const chrome = join(home, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')
  const chromium = join('/Applications', 'Chromium.app', 'Contents', 'MacOS', 'Chromium')
  const edge = join('/Applications', 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge')
  const files = new Set([chrome, chromium, edge])
  const locator = createBrowserLocator({
    platform: 'darwin', home, isExecutable: (file) => files.has(file),
  })
  assert.deepEqual(await locator.installed(), [
    { id: 'chrome', executable: chrome },
    { id: 'chromium', executable: chromium },
    { id: 'edge', executable: edge },
  ])
})

test('macOS does not report Safari as a supported browser', async () => {
  const lookedAt: string[] = []
  const locator = createBrowserLocator({
    platform: 'darwin', home: '/Users/test',
    isExecutable: (file) => { lookedAt.push(file); return file.includes('Safari') },
  })
  assert.deepEqual(await locator.installed(), [])
  assert.ok(lookedAt.length > 0)
  assert.ok(lookedAt.every((file) => !file.includes('Safari')))
})
