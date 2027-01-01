// TSUP-C-032.3 characterisation (flow:tsup-caller-revoke, step 4): closing a remote-access caller keeps its key in the
// daemon's key list. Committed before the caller learns to revoke; it must pass before and after that change.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootMediaDaemon, type MediaDaemon } from './test-support/media-daemon'
import { IngressCaller } from './test-support/store-access'
import { TestBackend } from './test-support/test-backend'

interface ListedKey {
  id: string
  prefix: string
}

async function listedKeys(daemon: MediaDaemon): Promise<ListedKey[]> {
  const res = await fetch(`${daemon.origin}/api/v1/keys`)
  assert.equal(res.status, 200, `the owner's key list answered ${res.status}`)
  return ((await res.json()) as { keys: ListedKey[] }).keys
}

test('TSUP-C-032.3 characterisation: closing a caller keeps its key in the daemon’s key list', async (t) => {
  const daemon = await bootMediaDaemon({ backends: { test: new TestBackend() } })
  t.after(() => daemon.stop())
  const before = await listedKeys(daemon)

  const caller = IngressCaller.open(daemon, ['media:generate'])
  const opened = await listedKeys(daemon)
  const minted = opened.filter((key) => !before.some((old) => old.id === key.id))
  assert.equal(minted.length, 1, 'opening the caller mints exactly one key')

  caller.close()

  assert.deepEqual(await listedKeys(daemon), opened, 'the key list after close is the list after open')
})
