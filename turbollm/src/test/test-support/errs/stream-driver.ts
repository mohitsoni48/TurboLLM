// The stream driver of checks.md (Harness): invalidation stream connections (InvalidationRelay, the writer the daemon
// gives each page) subscribed to one bus, each over its own scripted stream, with a keep-alive the test triggers.
// Relays are built with their production default log, so their lines reach the shared daemon log capture.
import { EventBus } from '../../../events/bus'
import { InvalidationRelay } from '../../../events/events-routes'
import { waitUntil } from '../../../media/test/test-support/jobs-capture'
import { ScriptedStream } from './scripted-stream'

export interface InvalidationConnection {
  stream: ScriptedStream
  relay: InvalidationRelay
  /** The key lists written to the page, one per `invalidate` event. */
  keys(): string[][]
}

export interface InvalidationConnections {
  connection(name: string): InvalidationConnection
  /** Emits `keys` on the bus and resolves once that window has been handed to every connection and its writes have
   *  settled. */
  emit(keys: readonly string[]): Promise<void>
  /** The keep-alive interval passes for every connection. */
  keepAlive(): void
}

export function invalidationConnections(names: readonly string[]): InvalidationConnections {
  const bus = new EventBus(1)
  const connections = new Map<string, InvalidationConnection>()
  let windows = 0
  bus.subscribe(() => {
    windows++
  })
  for (const name of names) {
    const stream = new ScriptedStream()
    const relay = new InvalidationRelay(stream)
    bus.subscribe((keys) => relay.hear(keys))
    connections.set(name, { stream, relay, keys: () => stream.dataOf('invalidate').map((data) => JSON.parse(data) as string[]) })
  }
  return {
    connection(name) {
      const found = connections.get(name)
      if (!found) throw new Error(`no connection ${name}`)
      return found
    },
    async emit(keys) {
      const before = windows
      for (const key of keys) bus.emit(key)
      await waitUntil(() => windows > before, `the window ${JSON.stringify(keys)} to be delivered`)
      await new Promise((resolve) => setImmediate(resolve))
    },
    keepAlive() {
      for (const { relay } of connections.values()) relay.heartbeat()
    },
  }
}
