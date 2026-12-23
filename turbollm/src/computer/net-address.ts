// What a host name or address is, for the navigation rules and the browser gateway.

export interface OwnAddressList {
  appPort: number
  enginePorts: number[]
  publishedHosts: string[]
  machineNames: string[]
}

/** Lower case, without IPv6 brackets or a trailing dot. */
export function bareHost(host: string): string {
  return host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

/** An IPv4 address carried in an IPv6 one (`::ffff:7f00:1`, `::ffff:127.0.0.1`) as that IPv4 address. */
function unmapped(host: string): string {
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(host)
  if (dotted) return dotted[1]
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
  if (!hex) return host
  const [high, low] = [Number.parseInt(hex[1], 16), Number.parseInt(hex[2], 16)]
  return [high >> 8, high & 255, low >> 8, low & 255].join('.')
}

export function isLoopbackAddress(host: string): boolean {
  const h = unmapped(bareHost(host))
  if (h === '::1' || h === '::' || h === 'localhost' || h.endsWith('.localhost')) return true
  const v4 = IPV4.exec(h)
  return !!v4 && (v4[1] === '127' || v4[1] === '0')
}

function isPrivateV4(a: number, b: number): boolean {
  if (a === 10 || (a === 192 && b === 168) || (a === 169 && b === 254)) return true
  return (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127)
}

/** On the local network by its address or by a name that only resolves there. Loopback not included. */
export function isPrivateHost(host: string): boolean {
  const h = unmapped(bareHost(host))
  const v4 = IPV4.exec(h)
  if (v4) return isPrivateV4(Number(v4[1]), Number(v4[2]))
  if (h.includes(':')) return /^(f[cd]|fe[89ab])/.test(h)
  return !h.includes('.') || /\.(local|lan|internal|home\.arpa)$/.test(h)
}

export function isThisMachine(host: string, own: OwnAddressList): boolean {
  if (isLoopbackAddress(host)) return true
  const h = unmapped(bareHost(host))
  return own.machineNames.some((name) => bareHost(name) === h)
}

export function isPublishedHost(host: string, own: OwnAddressList): boolean {
  const h = bareHost(host)
  return own.publishedHosts.some((published) => bareHost(published) === h)
}

/** TurboLLM itself: a published address, or one of its ports on this machine. */
export function isTurboLlmAddress(host: string, port: number, own: OwnAddressList, resolved: readonly string[] = []): boolean {
  if (isPublishedHost(host, own)) return true
  if (port !== own.appPort && !own.enginePorts.includes(port)) return false
  return isThisMachine(host, own) || resolved.some((address) => isThisMachine(address, own))
}
