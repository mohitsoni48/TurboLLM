import { afterEach, describe, expect, it, vi } from 'vitest'

interface JsdomConsole {
  on(event: 'jsdomError', listener: (error: Error) => void): void
  off(event: 'jsdomError', listener: (error: Error) => void): void
}

/** What jsdom reports as "Not implemented" while `run` runs: it prints these on its own console, not `console.error`. */
function jsdomReportsDuring(run: () => void): string[] {
  const jsdom = (window as unknown as { _virtualConsole: JsdomConsole })._virtualConsole
  const reports: string[] = []
  const listener = (error: Error): void => { reports.push(error.message) }
  jsdom.on('jsdomError', listener)
  try {
    run()
  } finally {
    jsdom.off('jsdomError', listener)
  }
  return reports
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the shared test setup', () => {
  it('gives a canvas no 2D context, quietly, as a browser without canvas would', () => {
    let context: unknown
    const reports = jsdomReportsDuring(() => { context = document.createElement('canvas').getContext('2d') })
    expect(context).toBeNull()
    expect(reports).toEqual([])
  })

  it('keeps that quiet context after a test restores its mocks', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null)
    vi.restoreAllMocks()
    expect(jsdomReportsDuring(() => document.createElement('canvas').getContext('2d'))).toEqual([])
  })
})
