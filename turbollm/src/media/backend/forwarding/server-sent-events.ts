// Reads the media host's event stream (Server-Sent Events) into named events with their JSON data. Comments (the
// keep-alive lines) and events whose data is not a JSON object are skipped; the stream's end or failure ends the loop.

export interface HostEvent {
  name: string
  data: Record<string, unknown>
}

export async function* serverSentEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<HostEvent> {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true }).replaceAll('\r\n', '\n')
    let split = buffer.indexOf('\n\n')
    while (split >= 0) {
      const event = parseBlock(buffer.slice(0, split))
      buffer = buffer.slice(split + 2)
      if (event) yield event
      split = buffer.indexOf('\n\n')
    }
  }
}

function parseBlock(block: string): HostEvent | null {
  let name = 'message'
  const data: string[] = []
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) name = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
  }
  if (data.length === 0) return null
  const parsed = jsonObject(data.join('\n'))
  return parsed ? { name, data: parsed } : null
}

function jsonObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}
