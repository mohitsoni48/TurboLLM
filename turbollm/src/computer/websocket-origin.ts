import { isIP } from 'node:net'
import type { Duplex } from 'node:stream'
import { bareHost, isPrivateHost, isThisMachine, type OwnAddressList } from './net-address'

const MAX_HEADERS = 16 * 1024
const PRELUDE_TIMEOUT_MS = 5_000
const HEADER_END = '\r\n\r\n'
const HTTP_HEADER = /^([!#$%&'*+.^_`|~\w-]+):[\t ]*([^\r\n]*)$/

type Prelude = { kind: 'opaque'; bytes: Buffer } | { kind: 'websocket'; bytes: Buffer; origin?: string }

/** Match the destination rule: an inward name, or any checked address on this host or network. */
export function isLocalGatewayHost(host: string, own: OwnAddressList): boolean {
  return isThisMachine(host, own) || isPrivateHost(host)
}

/** A browser sends a serialized HTTP(S) origin. A DNS origin is local only if every address is local. */
export async function isLocalWebSocketOrigin(
  origin: string | undefined, own: OwnAddressList, resolver: (host: string) => Promise<string[]>,
): Promise<boolean> {
  if (!origin) return false
  const url = URL.parse(origin)
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== origin) return false
  const host = bareHost(url.hostname)
  if (isIP(host) || host === 'localhost' || host.endsWith('.localhost')) return isLocalGatewayHost(host, own)
  const addresses = await resolver(host).catch(() => [])
  return addresses.length > 0 && addresses.every((address) => Boolean(isIP(address)) && isLocalGatewayHost(address, own))
}

function webSocketOrigin(header: string): { origin?: string } | null {
  const [request, ...lines] = header.split('\r\n')
  if (!/^GET [!-~]+ HTTP\/1\.1$/.test(request)) return null
  const fields = new Map<string, string>()
  for (const line of lines) {
    const field = HTTP_HEADER.exec(line)
    if (!field) return null
    const name = field[1].toLowerCase()
    if (fields.has(name)) return null
    fields.set(name, field[2].trim())
  }
  if (fields.get('upgrade')?.toLowerCase() !== 'websocket') return null
  if (!fields.get('connection')?.toLowerCase().split(',').some((token) => token.trim() === 'upgrade')) return null
  return { origin: fields.get('origin') }
}

/** Read just the first protocol message before opening a local upstream socket. Ordinary HTTPS stays opaque;
 *  this does not claim to contain a WebSocket carried inside TLS. Other plaintext tunnels are refused. */
export function readLocalConnectPrelude(socket: Duplex, head: Buffer): Promise<Prelude | null> {
  return new Promise((resolve) => {
    const prefix = Buffer.allocUnsafe(MAX_HEADERS)
    let used = 0
    const timeout = setTimeout(() => finish(null), PRELUDE_TIMEOUT_MS)
    timeout.unref()

    function finish(result: Prelude | null): void {
      clearTimeout(timeout)
      socket.off('end', stopped).off('close', stopped).off('error', stopped).off('readable', read)
      resolve(result)
    }
    function stopped(): void { finish(null) }
    function consume(chunk: Buffer): boolean {
      const before = used
      used += chunk.copy(prefix, used)
      if (used === 0) return false
      if (prefix[0] === 0x16) {
        if (used < 5) return false
        // A TLS handshake record is passed through byte for byte, with no origin assertion.
        const length = prefix.readUInt16BE(3)
        const opaque = prefix[1] === 3 && length > 0 && length <= MAX_HEADERS
        finish(opaque ? { kind: 'opaque', bytes: Buffer.concat([prefix.subarray(0, before), chunk]) } : null)
        return true
      }
      const end = prefix.subarray(0, used).indexOf(HEADER_END, Math.max(0, before - HEADER_END.length + 1))
      if (end !== -1) {
        const upgrade = webSocketOrigin(prefix.toString('latin1', 0, end))
        finish(upgrade ? { kind: 'websocket', ...upgrade, bytes: Buffer.concat([prefix.subarray(0, before), chunk]) } : null)
        return true
      }
      if (used < MAX_HEADERS) return false
      finish(null)
      return true
    }
    function read(): void {
      let chunk: Buffer | null
      while ((chunk = socket.read()) !== null) {
        if (consume(chunk)) return
      }
    }

    if (socket.destroyed || socket.readableEnded) return finish(null)
    if (consume(head)) return
    socket.once('end', stopped).once('close', stopped).once('error', stopped).on('readable', read)
  })
}
