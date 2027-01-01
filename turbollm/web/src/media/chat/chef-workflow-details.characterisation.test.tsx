// characterisation: flow:chef-manifest-ignored-field, the panel half (CHEF-C-070.4). The Details panel of a done result
// whose job ran on a manifest workflow that leaves negative prompt unmapped shows, from the Details answer MGCH-C-038.3
// sets (`{job, media}`), the negative prompt row marked as not used by this workflow and the workflow's name and version.
// The answer is the one the daemon half (src/chat/test/chef-workflow-details.characterisation.test.ts) reads from the
// daemon for the no-negative manifest workflow (src/media/test/test-support/no-negative-workflow.ts, NO_NEGATIVE).
// Passes on the base.
import { closeChatApp, openChatApp } from '../../test/mgch-chat-app'
import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusTarget } from '../../test/mgen-a11y'
import { CHAT_ID, chatMediaItem, chatShows, endedJob, forcedChat, generationPart, installCardRoutes, JOB_ID, mediaRecord, PART_ID, shownText } from '../../test/mgch-card-scene'
import { chatText } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  closeChatApp()
  vi.restoreAllMocks()
})

/** The no-negative manifest workflow's name and version (NO_NEGATIVE in the daemon's test support). */
const NO_NEGATIVE = { name: 'no-negative', version: '1' }
const PROMPT = 'a fox'

/** The Details answer for the job run on NO_NEGATIVE, as MGCH-C-038.3 sets it. */
const DETAILS = {
  job: {
    id: JOB_ID,
    mode: 'text_to_image',
    requested: { prompt: PROMPT, negative_prompt: 'blur', seed: null },
    resolved: { seed: 7, steps: 4, width: 8, height: 8 },
    workflow: NO_NEGATIVE,
    ignored_fields: ['negative_prompt'],
    media_ids: ['m-1'],
  },
  media: [mediaRecord('m-1', { width: 8, height: 8 })],
}

describe('flow:chef-manifest-ignored-field, Details panel (characterisation)', () => {
  it('CHEF-C-070.4 Details shows the negative prompt as not used by this workflow and the workflow name and version from the job record', async () => {
    await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      forcedChat(d, [generationPart({ lastState: 'done', mediaItems: [{ id: 'm-1', type: 'image', width: 8, height: 8 }], requested: { mode: 'text_to_image', prompt: PROMPT } })], { prompt: PROMPT })
      d.jobs.set(JOB_ID, endedJob(JOB_ID, 'done', { mediaIds: ['m-1'] }))
      d.seed(chatMediaItem('m-1', { width: 8, height: 8, prompt: PROMPT }))
      d.details.set(PART_ID, DETAILS)
    })
    await chatShows(`/image ${PROMPT}`)

    fireEvent.click(focusTarget(await screen.findByTestId('mgch.result.details', undefined, { timeout: 3_000 })))
    const panel = await screen.findByTestId('mgch.result.details_panel', undefined, { timeout: 2_000 })

    const negative = within(panel).getByText(chatText('mgch.panel.negative_prompt')).nextElementSibling
    expect(shownText(negative), 'the negative prompt row is marked as not used').toContain(chatText('mgch.panel.field_unused'))
    const workflow = within(panel).getByText(chatText('mgch.panel.workflow')).nextElementSibling
    expect(shownText(workflow)).toBe(`${NO_NEGATIVE.name} ${NO_NEGATIVE.version}`)
  })
})
