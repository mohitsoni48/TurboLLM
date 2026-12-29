import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type GridPaging, useNextPageNearEnd } from './GalleryGrid'
import type { WindowWatcher } from './thumbnail-window'

/** The last tile is in the window. */
const nearEnd = { subscribe: () => () => {}, lastInWindow: () => 0 } as unknown as WindowWatcher

const paging = (isFetchNextPageError: boolean, fetchNextPage: () => void): GridPaging => ({ hasNextPage: true, isFetchingNextPage: false, isFetchNextPageError, fetchNextPage })

describe('the next gallery page', () => {
  afterEach(() => vi.useRealTimers())

  it('is asked for at once near the end', () => {
    const fetch = vi.fn()
    renderHook(() => useNextPageNearEnd(nearEnd, 1, paging(false, fetch)))
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('that failed is asked for again only after a pause', () => {
    vi.useFakeTimers()
    const fetch = vi.fn()
    renderHook(() => useNextPageNearEnd(nearEnd, 1, paging(true, fetch)))
    vi.advanceTimersByTime(4999)
    expect(fetch).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
