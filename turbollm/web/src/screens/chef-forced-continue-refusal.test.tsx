// characterisation (RP-32, CHEF-C-011.8 web reader, CHEF-C-010.2): flow:chef-web-forced-continue-refusal, page half.
// The page toasts the `error.message` of a refused Regenerate or Save & Resend (lib/chat-session.ts follow), and the
// status line "Request failed with status N." when the body has none (the base body of a forced refusal). The page
// does not change: once the daemon's body carries the parent's reason as `message` (CHEF-C-101, checked by
// src/chat/test/chef-refusal-body.test.ts), the toast reads that reason. Runs the real app at the chat over the chat
// daemon; toasts are read from the live region log.
import { closeChatApp, openChatApp } from '../test/mgch-chat-app'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from '../components/ui/sonner'
import { recordAnnouncements } from '../test/mgen-a11y'
import { CHAT_ID, forcedChat, generationPart } from '../test/mgch-card-scene'
import { chatText } from '../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

// Sonner keeps its toasts in a module store across mounts: one test's toast must not be the next test's text.
afterEach(() => {
  toast.dismiss()
  closeChatApp()
})

const QUEUE_FULL = chatText('mgen.error.queue_full')
const DENIED = chatText('mgen.error.permission_denied', { capability: 'media:generate' })

/** The parent's body before CHEF-C-101 (vector chef_refusal_reading rr-012, rr-015). */
function bodyBefore(category: string, reasonKey: string, reason: string): Record<string, unknown> {
  return { error: { category, code: reasonKey, reason } }
}

/** The chat route's body after CHEF-C-101 (vector chef_refusal_reading rr-013, rr-014). */
function bodyAfter(category: string, reasonKey: string, reason: string): Record<string, unknown> {
  return { error: { code: category, message: reason, category, reason, reason_key: reasonKey } }
}

async function openForcedReply() {
  const opened = await openChatApp(`/chat/${CHAT_ID}`, {}, (daemon) => forcedChat(daemon, [generationPart({ lastState: 'done' })]))
  await screen.findAllByTestId('chat.message.assistant', undefined, { timeout: 10_000 })
  return opened
}

async function pressRegenerate(): Promise<void> {
  const replies = await screen.findAllByTestId('chat.message.assistant')
  await userEvent.click(within(replies.at(-1) as HTMLElement).getByTestId('chat.message.regenerate'))
}

async function saveAndResend(text: string): Promise<void> {
  const questions = await screen.findAllByTestId('chat.message.user')
  await userEvent.click(within(questions.at(-1) as HTMLElement).getByTestId('chat.message.edit'))
  const editor = document.activeElement as HTMLTextAreaElement
  await userEvent.clear(editor)
  await userEvent.type(editor, text)
  await userEvent.click(await screen.findByTestId('chat.message.edit_save'))
}

describe('flow:chef-web-forced-continue-refusal (page half, characterisation)', () => {
  it('CHEF-C-011.8 a Regenerate refused 429 with the new body toasts the parent reason string:mgen.error.queue_full once (rr-013)', async () => {
    const { daemon } = await openForcedReply()
    const log = recordAnnouncements()
    daemon.answerNextContinue({ status: 429, body: bodyAfter('queue_full', 'mgen.error.queue_full', QUEUE_FULL) })

    await pressRegenerate()

    await waitFor(() => expect(log.announcements.map((a) => a.text)).toContain(QUEUE_FULL))
    expect(log.announcements.filter((a) => a.text.includes('Request failed with status'))).toEqual([])
    log.stop()
  })

  it('CHEF-C-011.8 with the base body (no message) the same Regenerate toasts "Request failed with status 429." (rr-012)', async () => {
    const { daemon } = await openForcedReply()
    const log = recordAnnouncements()
    daemon.answerNextContinue({ status: 429, body: bodyBefore('queue_full', 'mgen.error.queue_full', QUEUE_FULL) })

    await pressRegenerate()

    await waitFor(() => expect(log.announcements.map((a) => a.text)).toContain('Request failed with status 429.'))
    log.stop()
  })

  it('CHEF-C-011.8 a Save & Resend refused 403 with the new body toasts the parent reason naming media:generate and keeps the edit open with the typed text (rr-014)', async () => {
    const { daemon } = await openForcedReply()
    const log = recordAnnouncements()
    daemon.answerNextContinue({ status: 403, body: bodyAfter('permission_denied', 'mgen.error.permission_denied', DENIED) })

    await saveAndResend('/video calm waves')

    await waitFor(() => expect(log.announcements.map((a) => a.text)).toContain(DENIED))
    expect(screen.getByTestId('chat.message.edit_save')).toBeInTheDocument()
    expect(screen.getByDisplayValue('/video calm waves')).toBeInTheDocument()
    log.stop()
  })

  it('CHEF-C-010.2 a Regenerate refused generation_in_flight toasts the chat refusal message, as today (rr-008)', async () => {
    const { daemon } = await openForcedReply()
    const log = recordAnnouncements()
    const message = 'A generation is already running for this conversation.'
    daemon.answerNextContinue({ status: 409, body: { error: { code: 'generation_in_flight', message } } })

    await pressRegenerate()

    await waitFor(() => expect(log.announcements.map((a) => a.text)).toContain(message))
    expect(daemon.requestsTo('POST', new RegExp(`/conversations/${CHAT_ID}/continue$`))).toHaveLength(1)
    log.stop()
  })
})
