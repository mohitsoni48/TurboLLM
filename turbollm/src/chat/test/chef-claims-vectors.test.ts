// vector chef_claims (RP-36, RP-38, CHEF-C-050 to CHEF-C-054, CHEF-C-105) against the two one-step claims of the seam
// plan (section 3.3): `ChatTurns.claim` / `claimForCompaction`, which take the chat slot or answer its holder
// (`{ taken: true } | { heldBy }`), and `RequestKeyClaims.claim(key)` in src/chat/request-key-claims.ts, which answers
// `{ runs: release } | { waits }`, one instance per daemon. A send that runs checks the stored replies first (the
// forced routes' replay, which also answers after a restart). The base claim answers nothing and the registry module
// does not exist, so these fail there.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ChatTurns } from '../chat-turns'
import { chefCases } from './test-support/chef-vectors'
import { plannedExport, plannedModule } from './test-support/planned-module'

type Op =
  | { op: 'slot_claim'; chat: string; who: string; kind: 'turn' | 'compaction' | 'forced_submit' }
  | { op: 'slot_release'; chat: string }
  | { op: 'slot_read'; chat: string; who: string }
  | { op: 'send_claim'; key: string; who: string; daemon?: string }
  | { op: 'send_end'; who: string; outcome: 'stored' | 'refused' }
  | { op: 'restart' }

interface ClaimsExpect {
  answers: [string, string][]
  fresh_sends: number
  stored_replies: Record<string, number>
}

type SlotAnswer = { taken: true } | { heldBy: AbortController }
type KeyAnswer = { runs: () => void } | { waits: Promise<void> }
interface RequestKeyClaimsLike {
  claim(key: string): KeyAnswer
}

async function requestKeyClaims(): Promise<new () => RequestKeyClaimsLike> {
  const module = await plannedModule<Record<string, unknown>>(new URL('../request-key-claims.ts', import.meta.url), '3.3')
  return plannedExport(module, 'RequestKeyClaims', '3.3')
}

const turns = () => new ChatTurns(() => {})

/** Plays one case's operations and answers what each claimant was told, in order. */
async function play(ops: Op[]): Promise<ClaimsExpect> {
  const Claims = ops.some((op) => op.op === 'send_claim') ? await requestKeyClaims() : null
  const answers: [string, string][] = []
  const slots = turns()
  const holders = new Map<string, { who: string; ac: AbortController }>()
  const byController = new Map<AbortController, string>()
  const registries = new Map<string, RequestKeyClaimsLike>()
  const stored: Record<string, number> = {}
  const running = new Map<string, { release: () => void; storeKey: string }>()
  let fresh = 0

  const refusal = (held: AbortController) => `refused ${slots.isCompaction(held) ? 'compaction_in_progress' : 'generation_in_flight'}, held by ${byController.get(held)}`
  const registry = (daemon: string) => {
    let found = registries.get(daemon)
    if (!found) {
      assert.ok(Claims)
      found = new Claims()
      registries.set(daemon, found)
    }
    return found
  }
  const sendClaim = async (daemon: string, key: string, who: string): Promise<void> => {
    const storeKey = `${daemon}/${key}`
    for (;;) {
      const answer = registry(daemon).claim(key)
      if ('waits' in answer) {
        answers.push([who, 'waits'])
        await answer.waits
        continue
      }
      if (stored[storeKey]) {
        answers.push([who, 'replay'])
        answer.runs()
        return
      }
      answers.push([who, 'runs'])
      fresh++
      running.set(who, { release: answer.runs, storeKey })
      return
    }
  }
  const ticks = async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  }

  for (const op of ops) {
    switch (op.op) {
      case 'slot_claim': {
        const ac = new AbortController()
        byController.set(ac, op.who)
        const answer = (op.kind === 'compaction' ? slots.claimForCompaction(op.chat, ac) : slots.claim(op.chat, ac, `reply-${op.who}`)) as unknown as SlotAnswer | undefined
        assert.ok(answer && typeof answer === 'object', `plan section 3.3: claim answers { taken } or { heldBy }, it answered ${String(answer)}`)
        if ('taken' in answer) {
          holders.set(op.chat, { who: op.who, ac })
          answers.push([op.who, 'taken'])
        } else {
          answers.push([op.who, refusal(answer.heldBy)])
        }
        break
      }
      case 'slot_release': {
        const holder = holders.get(op.chat)
        if (holder) slots.release(op.chat, holder.ac)
        holders.delete(op.chat)
        break
      }
      case 'slot_read': {
        const held = slots.held(op.chat)
        answers.push([op.who, held ? refusal(held) : 'idle'])
        break
      }
      case 'send_claim':
        void sendClaim(op.daemon ?? 'D', op.key, op.who)
        await ticks()
        break
      case 'send_end': {
        const run = running.get(op.who)
        assert.ok(run, `${op.who} is running`)
        running.delete(op.who)
        if (op.outcome === 'stored') stored[run.storeKey] = 1
        run.release()
        await ticks()
        break
      }
      case 'restart':
        registries.clear()
        break
    }
  }
  return { answers, fresh_sends: fresh, stored_replies: stored }
}

describe('vector chef_claims', () => {
  for (const c of chefCases<{ ops: Op[] }, ClaimsExpect>('chef_claims')) {
    it(`${c.id} ${c.note}`, async () => {
      assert.deepEqual(await play(c.input.ops), c.expect)
    })
  }
})
