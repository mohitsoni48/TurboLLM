import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { VoiceCaptions } from './VoiceCaptions'

describe('VoiceCaptions', () => {
  it('shows what the user said and what is being read', () => {
    render(<VoiceCaptions user="What is the weather like?" assistant={{ text: 'It is sunny today.', spokenTo: 5 }} />)
    expect(screen.getByText('What is the weather like?')).toBeInTheDocument()
    expect(screen.getByTestId('caption-spoken')).toHaveTextContent('It is')
    expect(screen.getByTestId('caption-unspoken')).toHaveTextContent('sunny today.')
  })

  it('is not a live region: the transcript already holds the words', () => {
    const { container } = render(<VoiceCaptions user="Hello" assistant={null} />)
    expect(container.firstElementChild?.getAttribute('aria-live')).toBe('off')
  })

  it('leaves out a line with nothing in it', () => {
    render(<VoiceCaptions user="" assistant={null} />)
    expect(screen.queryByTestId('caption-user')).toBeNull()
    expect(screen.queryByTestId('caption-assistant')).toBeNull()
  })

  it('never highlights past the end of the piece', () => {
    render(<VoiceCaptions user="" assistant={{ text: 'Done.', spokenTo: 99 }} />)
    expect(screen.getByTestId('caption-spoken')).toHaveTextContent('Done.')
    expect(screen.getByTestId('caption-unspoken')).toHaveTextContent('')
  })
})
