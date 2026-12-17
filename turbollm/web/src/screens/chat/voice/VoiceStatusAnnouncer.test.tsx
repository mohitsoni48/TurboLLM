import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceStatusAnnouncer } from './VoiceStatusAnnouncer'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const status = () => screen.getByRole('status')
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

describe('VoiceStatusAnnouncer', () => {
  it('is a polite, visually hidden status region', () => {
    render(<VoiceStatusAnnouncer label="listening" notice={null} />)
    expect(status().getAttribute('aria-live')).toBe('polite')
    expect(status().className).toContain('sr-only')
  })

  it('announces the state word once it has held for 300 ms', () => {
    render(<VoiceStatusAnnouncer label="listening" notice={null} />)
    wait(299)
    expect(status()).toHaveTextContent('')
    wait(1)
    expect(status()).toHaveTextContent('Listening')
  })

  it('announces only the last of states that change quickly', () => {
    const { rerender } = render(<VoiceStatusAnnouncer label="listening" notice={null} />)
    wait(300)
    const seen: string[] = []
    const observer = new MutationObserver(() => seen.push(status().textContent ?? ''))
    observer.observe(status(), { childList: true, characterData: true, subtree: true })
    rerender(<VoiceStatusAnnouncer label="hearing" notice={null} />)
    wait(50)
    rerender(<VoiceStatusAnnouncer label="thinking" notice={null} />)
    wait(299)
    expect(status()).toHaveTextContent('Listening')
    wait(1)
    expect(status()).toHaveTextContent('Thinking')
    observer.disconnect()
    expect(seen.filter((t) => t.includes('Hearing'))).toEqual([])
  })

  it('does not announce the same state twice', () => {
    const { rerender } = render(<VoiceStatusAnnouncer label="speaking" notice={null} />)
    wait(300)
    const node = status().firstChild
    rerender(<VoiceStatusAnnouncer label="thinking" notice={null} />)
    rerender(<VoiceStatusAnnouncer label="speaking" notice={null} />)
    wait(300)
    expect(status()).toHaveTextContent('Speaking')
    expect(status().firstChild).toBe(node)
  })

  it('announces a notice once, with the state it arrives in', () => {
    const { rerender } = render(<VoiceStatusAnnouncer label="listening" notice={null} />)
    wait(300)
    rerender(<VoiceStatusAnnouncer label="listening" notice="Using basic end-of-turn detection" />)
    wait(300)
    expect(status()).toHaveTextContent('Listening. Using basic end-of-turn detection')
    rerender(<VoiceStatusAnnouncer label="hearing" notice="Using basic end-of-turn detection" />)
    wait(300)
    expect(status()).toHaveTextContent('Hearing you')
    expect(status()).not.toHaveTextContent('end-of-turn')
  })

  it('says nothing when only the notice clears (N31)', () => {
    const { rerender } = render(<VoiceStatusAnnouncer label="listening" notice="Using basic end-of-turn detection" />)
    wait(300)
    const node = status().firstChild
    rerender(<VoiceStatusAnnouncer label="listening" notice={null} />)
    wait(300)
    expect(status()).toHaveTextContent('Listening. Using basic end-of-turn detection')
    expect(status().firstChild).toBe(node)
  })
})
