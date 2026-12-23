// The ports of the servers this daemon has listening beside the app: engines, speech-to-text, the remote-access
// ingress. Computer keeps its browser away from them.
const held = new Map<symbol, number>()

/** Records `port` as in use by a server of TurboLLM's until the returned function is called. */
export function holdPort(port: number): () => void {
  const key = Symbol('server port')
  held.set(key, port)
  return () => { held.delete(key) }
}

export function heldPorts(): number[] {
  return [...new Set(held.values())]
}
