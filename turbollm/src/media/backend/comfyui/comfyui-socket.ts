// ComfyUI's websocket for one client ID: JSON status messages and binary preview frames. Opened on the first job and
// kept while ComfyUI answers; when it closes, the backend is told so prompts it was following can end.

export interface ComfyMessage {
  type: string
  data: Record<string, unknown>
}

export interface ComfySocketListener {
  message(message: ComfyMessage): void
  binary(bytes: Uint8Array): void
  lost(): void
}

const OPEN_DEADLINE_MS = 10_000

export class ComfySocket {
  private socket: WebSocket | null = null
  private opening: Promise<void> | null = null
  private closed = false

  constructor(
    private readonly url: () => string,
    private readonly listener: ComfySocketListener,
  ) {}

  /** Resolves once the socket is open (opening it when it is not). */
  open(): Promise<void> {
    if (this.socket?.readyState === WebSocket.OPEN) return Promise.resolve()
    this.closed = false
    this.opening ??= this.connect().finally(() => {
      this.opening = null
    })
    return this.opening
  }

  close(): void {
    this.closed = true
    this.socket?.close()
    this.socket = null
  }

  private connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(this.url())
      socket.binaryType = 'arraybuffer'
      const deadline = setTimeout(() => {
        socket.close()
        reject(new Error('ComfyUI did not open its websocket in time'))
      }, OPEN_DEADLINE_MS)
      socket.addEventListener('open', () => {
        clearTimeout(deadline)
        this.socket = socket
        resolve()
      })
      socket.addEventListener('error', () => {
        clearTimeout(deadline)
        reject(new Error('ComfyUI websocket failed'))
      })
      socket.addEventListener('message', (event: MessageEvent) => this.receive(event.data))
      socket.addEventListener('close', () => {
        clearTimeout(deadline)
        if (this.socket !== socket) return
        this.socket = null
        if (!this.closed) this.listener.lost()
      })
    })
  }

  private receive(data: unknown): void {
    if (data instanceof ArrayBuffer) {
      this.listener.binary(new Uint8Array(data))
      return
    }
    if (typeof data !== 'string') return
    const parsed = parseMessage(data)
    if (parsed) this.listener.message(parsed)
  }
}

function parseMessage(text: string): ComfyMessage | null {
  try {
    const value = JSON.parse(text) as { type?: unknown; data?: unknown }
    if (typeof value.type !== 'string' || value.data === null || typeof value.data !== 'object') return null
    return { type: value.type, data: value.data as Record<string, unknown> }
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}
