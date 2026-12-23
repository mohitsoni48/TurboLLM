// The fake upload transport of the web fake daemon (test-support TSUP-C-043.2): an XMLHttpRequest that reports upload
// progress in UPLOAD_STEPS and then answers from the page's route table (fake-daemon-table.ts), as the gallery's
// uploads (a chat import) send. It sends nothing anywhere.
import { act } from '@testing-library/react'

export type XhrHandler = (method: string, url: string, body: unknown) => Promise<Response>

/** Upload progress steps the fake reports for a sent body, in fractions of its size. */
export const UPLOAD_STEPS = [0, 0.2, 0.4, 0.6, 0.8, 1]

/** An XMLHttpRequest that answers from the fake daemon: upload progress in UPLOAD_STEPS, then the answer. It sends
 *  nothing anywhere. */
export function fakeXhrClass(handle: XhrHandler): typeof XMLHttpRequest {
  class FakeUpload extends EventTarget {
    onprogress: ((event: ProgressEvent) => void) | null = null
    onload: ((event: ProgressEvent) => void) | null = null
    onloadend: ((event: ProgressEvent) => void) | null = null
  }
  class FakeXhr extends EventTarget {
    static readonly UNSENT = 0
    static readonly OPENED = 1
    static readonly HEADERS_RECEIVED = 2
    static readonly LOADING = 3
    static readonly DONE = 4
    readyState = 0
    status = 0
    statusText = ''
    responseText = ''
    response: unknown = ''
    responseType: XMLHttpRequestResponseType = ''
    responseURL = ''
    timeout = 0
    withCredentials = false
    readonly upload = new FakeUpload()
    onload: ((event: ProgressEvent) => void) | null = null
    onerror: ((event: ProgressEvent) => void) | null = null
    onabort: ((event: ProgressEvent) => void) | null = null
    onloadend: ((event: ProgressEvent) => void) | null = null
    ontimeout: ((event: ProgressEvent) => void) | null = null
    onreadystatechange: ((event: Event) => void) | null = null
    private method = 'GET'
    private url = ''
    private aborted = false
    private headers = new Headers()

    open(method: string, url: string | URL) {
      this.method = method.toUpperCase()
      this.url = String(url)
      this.readyState = 1
      this.fire(this, 'readystatechange', new Event('readystatechange'))
    }
    setRequestHeader(_name: string, _value: string) {}
    overrideMimeType(_type: string) {}
    getResponseHeader(name: string) {
      return this.headers.get(name)
    }
    getAllResponseHeaders() {
      return [...this.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\r\n')
    }
    abort() {
      this.aborted = true
      this.fire(this, 'abort', new ProgressEvent('abort'))
    }
    send(body?: Document | XMLHttpRequestBodyInit | null) {
      const total = body instanceof Blob ? body.size : typeof body === 'string' ? body.length : 0
      void (async () => {
        for (const step of UPLOAD_STEPS) {
          await new Promise((resolve) => setTimeout(resolve, 25))
          if (this.aborted) return
          const event = new ProgressEvent('progress', { lengthComputable: true, loaded: Math.round(total * step), total })
          this.fire(this.upload, 'progress', event)
        }
        this.fire(this.upload, 'load', new ProgressEvent('load', { lengthComputable: true, loaded: total, total }))
        const answer = await handle(this.method, this.url, body ?? null)
        if (this.aborted) return
        const text = await answer.text()
        this.headers = answer.headers
        this.status = answer.status
        this.responseText = text
        this.response = this.responseType === 'json' ? safeParse(text) : text
        this.readyState = 4
        this.fire(this, 'readystatechange', new Event('readystatechange'))
        this.fire(this, 'load', new ProgressEvent('load'))
        this.fire(this, 'loadend', new ProgressEvent('loadend'))
      })()
    }
    private fire(target: EventTarget, type: string, event: Event) {
      const handler = (target as unknown as Record<string, unknown>)[`on${type}`]
      if (typeof handler === 'function') act(() => (handler as (e: Event) => void).call(target, event))
      act(() => {
        target.dispatchEvent(event)
      })
    }
  }
  return FakeXhr as unknown as typeof XMLHttpRequest
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

/** Puts `fakeXhrClass(handle)` in place of the page's XMLHttpRequest; the returned function puts back the one before. */
export function installFakeXhr(handle: XhrHandler): () => void {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest')
  Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, writable: true, value: fakeXhrClass(handle) })
  return () => {
    if (before) Object.defineProperty(globalThis, 'XMLHttpRequest', before)
    else Reflect.deleteProperty(globalThis, 'XMLHttpRequest')
  }
}
