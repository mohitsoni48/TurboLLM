// Credentials and a loaded chat model for the jobs and queue checks (checks.md, Harness: contract client "as a chosen
// credential", chat-model). A second credential is a Turbo Link token through the façade, because a remote-access key
// arriving on loopback is the owner's own (auth.ts isLocalRequest). The chat model is a stand-in llama-server started
// through the daemon's own engine Manager, so the queue's swap unloads and reloads a real engine process.
import { randomUUID } from 'node:crypto'
import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import { generateApiKey } from '../../../auth'
import type { ApiKey, Config, Engine } from '../../../config/config'
import type { LinkCapability } from '../../../link/types'
import { freePort } from '../../../test-support/stand-in-engine'
import { tmpDir } from '../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../util/atomic-write'
import type { EventLog } from './event-log'
import type { MediaDaemon } from './media-daemon'

export interface LinkToken {
  /** The raw token the linked device presents. */
  token: string
  /** Adds the token's key to the config and turns Turbo Link on (call from a boot `configure`). */
  grantIn(c: Config): void
}

/** A Turbo Link token with the given capabilities (`media:generate` is the capability MGEN-C-070 adds). */
export function linkToken(capabilities: string[]): LinkToken {
  const { full, hash, prefix } = generateApiKey()
  const key: ApiKey = {
    id: randomUUID(),
    name: 'linked-device',
    hash,
    prefix,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    grant: { kind: 'link', capabilities: capabilities as LinkCapability[] },
  }
  return {
    token: full,
    grantIn(c) {
      c.daemon.experimental.turboLink = true
      c.apiKeys.push(key)
    },
  }
}

/** A stand-in llama-server: answers /health on --port after 100 ms and exits on SIGTERM. */
const STAND_IN_ENGINE_JS = `
const http = require('http')
const args = process.argv.slice(2)
const port = Number(args[args.indexOf('--port') + 1])
setTimeout(() => {
  http.createServer((req, res) => { res.writeHead(req.url === '/health' ? 200 : 404); res.end('{}') }).listen(port, '127.0.0.1')
}, 100)
process.on('SIGTERM', () => process.exit(0))
`

export interface StandInChatModel {
  engine: Engine
  modelKey: string
  /** Registers and selects the stand-in engine (call from a boot `configure`). */
  register(c: Config): void
  /** Loads the chat model on the daemon's engine with a non-default context size; resolves once it runs. */
  load(daemon: MediaDaemon): Promise<void>
}

/** The chat-model fixture on a stand-in engine (POSIX only: the engine is a shell wrapper around a node script). */
export function standInChatModel(): StandInChatModel {
  const dir = tmpDir('tllm-mgen-chat-model-')
  writeFileAtomicSync(join(dir, 'engine.js'), STAND_IN_ENGINE_JS)
  const bin = join(dir, 'llama-server')
  writeFileAtomicSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'engine.js')}" "$@"\n`)
  chmodSync(bin, 0o755)
  const modelPath = join(dir, 'chat-model.gguf')
  writeFileAtomicSync(modelPath, 'GGUF')
  const engine: Engine = { id: 'stand-in', name: 'Stand-in', binPath: bin, kind: 'llama-server', version: '', capabilities: { kvTypes: [], flags: [] }, addedAt: '' }
  const modelKey = 'chat-model|Q4_K_M|1'
  return {
    engine,
    modelKey,
    register(c) {
      c.engines = [engine]
      c.activeEngineId = engine.id
    },
    async load(daemon) {
      const model = { key: modelKey, name: 'chat-model', quant: 'Q4_K_M', ctx: 6144, vision: false }
      await daemon.deps.manager.start({ engine, model, modelPath, extraArgs: ['-c', '6144'], preferredPort: await freePort() })
      const state = daemon.deps.manager.status().state
      if (state !== 'running') throw new Error(`the stand-in chat model did not start (state ${state})`)
    },
  }
}

/** A subscriber of the daemon event channel whose stream is open, so no event sent after this resolves is missed. */
export async function subscribed(daemon: MediaDaemon): Promise<EventLog> {
  const events = daemon.subscribe()
  await events.opened
  return events
}
