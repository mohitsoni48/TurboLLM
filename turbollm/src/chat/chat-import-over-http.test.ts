// inspect:tsup-chat-import-over-http (TSUP-C-044.1): chat import tests drive the import over HTTP on a booted daemon.
// No chat import test registers the chat routes or the import route on an app it builds itself.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const CHAT_DIR = dirname(fileURLToPath(import.meta.url))
const CHAT_IMPORT_TEST = /^chat-(import|routes\.import).*\.test\.ts$/
const ROUTE_TABLE_BY_HAND = [/\bregisterChatRoutes\s*\(/, /\bregisterChatImportRoutes\s*\(/, /\bnew\s+Hono\s*\(/]

test('TSUP-C-044.1 no chat import test builds the chat route table by hand', () => {
  const files = readdirSync(CHAT_DIR).filter((name) => CHAT_IMPORT_TEST.test(name))
  assert.ok(files.includes('chat-import-routes.characterisation.test.ts'), 'the over-HTTP characterisation is among the scanned files')
  const handBuilt = files.flatMap((name) => {
    const source = readFileSync(join(CHAT_DIR, name), 'utf8')
    return ROUTE_TABLE_BY_HAND.filter((pattern) => pattern.test(source)).map((pattern) => `${name}: ${pattern.source}`)
  })
  assert.deepEqual(handBuilt, [])
})
