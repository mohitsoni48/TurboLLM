// flow:errs-web-reconnect (error-surfacing checks.md), characterisation: when the daemon side ends the page's event
// channel normally (a clean end, the fake daemon's endStreams), the web app opens the channel again and reads afresh
// what the Chats screen shows; the conversation stays listed. Passes before and after the change (ERRS-C-014.5).
import { waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeGalleryApp, openGalleryApp } from '../test/mggl-app'
import { conversationMessages, T0 } from '../test/mggl-scenes'

vi.setConfig({ testTimeout: 60_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

describe('ERRS-C-014.5 the web app after the daemon ends its event channel', () => {
  it('ERRS-C-014.5 (characterisation) the web app reopens an event stream the daemon ended and refetches the conversation list it shows', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/chat/A', {}, (d) => d.addChat('A', 'Fox studies', T0, conversationMessages('A', 2)))
    await waitFor(() => expect(daemon.media.openStreams()).toBeGreaterThan(0), { timeout: 15_000 })
    const mark = daemon.requests.length
    daemon.media.endStreams()
    const requestsSinceEnd = () => daemon.requests.slice(mark)
    await waitFor(() => expect(requestsSinceEnd().some((r) => r.method === 'GET' && r.path === '/api/v1/events')).toBe(true), { timeout: 30_000 })
    await waitFor(() => expect(daemon.media.openStreams()).toBeGreaterThan(0), { timeout: 30_000 })
    await waitFor(() => expect(requestsSinceEnd().some((r) => r.method === 'GET' && r.path === '/api/v1/conversations')).toBe(true), { timeout: 30_000 })
    expect(tab.root.textContent ?? '').toContain('Fox studies')
  })
})
