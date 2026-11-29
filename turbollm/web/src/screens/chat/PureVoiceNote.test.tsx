// The line beside the voice bar while a voice conversation runs with a model that hears and answers aloud: it says the
// replies are spoken, and whether what the user says is written down.
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PureVoiceNote } from './PureVoiceNote'

const voiceStatus: { data: { stt: { available: boolean } } | undefined } = { data: undefined }
vi.mock('../../lib/voice/voice-queries', () => ({
  useVoiceStatus: () => voiceStatus,
}))

const SPEAKING_MODEL = { audio: true, audioOut: true }
const SPOKEN_REPLIES = 'Audio model: spoken replies'
const NOT_WRITTEN_DOWN = 'What you say is not written down: speech-to-text is not set up'

function renderNote(props: Partial<Parameters<typeof PureVoiceNote>[0]> = {}) {
  return render(
    <MemoryRouter>
      <PureVoiceNote active model={SPEAKING_MODEL} remote={false} {...props} />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  voiceStatus.data = { stt: { available: true } }
})

describe('PureVoiceNote', () => {
  it('says the replies are spoken, and nothing more, when speech-to-text is set up', () => {
    renderNote()
    expect(screen.getByText(SPOKEN_REPLIES)).toBeInTheDocument()
    expect(screen.queryByText(NOT_WRITTEN_DOWN)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Open Settings' })).toBeNull()
  })

  it('says what is said is not written down, with a link to the voice settings, when speech-to-text is not set up', () => {
    voiceStatus.data = { stt: { available: false } }
    renderNote()
    expect(screen.getByText(SPOKEN_REPLIES)).toBeInTheDocument()
    expect(screen.getByText(NOT_WRITTEN_DOWN)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open Settings' })).toHaveAttribute('href', '/settings?section=voice')
  })

  it('says the same while the voice status is not known yet, or the daemon has none', () => {
    voiceStatus.data = undefined
    renderNote()
    expect(screen.getByText(NOT_WRITTEN_DOWN)).toBeInTheDocument()
  })

  it('renders nothing for a model that does not answer aloud, or does not hear', () => {
    const { container: writes } = renderNote({ model: { audio: true, audioOut: false } })
    expect(writes).toBeEmptyDOMElement()
    const { container: deaf } = renderNote({ model: { audio: false, audioOut: true } })
    expect(deaf).toBeEmptyDOMElement()
    const { container: none } = renderNote({ model: null })
    expect(none).toBeEmptyDOMElement()
  })

  it('renders nothing for a linked machine\'s model', () => {
    const { container } = renderNote({ remote: true })
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing while the voice conversation is off', () => {
    const { container } = renderNote({ active: false })
    expect(container).toBeEmptyDOMElement()
  })
})
