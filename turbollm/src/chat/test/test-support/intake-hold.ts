// The parent's intake as the chat's media port reaches it (`deps.media.module.intake.accept`), wrapped for the claims
// checks (CHEF-C-053, CHEF-C-054): each call can be held until the test lets it go, and refused with a category in
// place of the parent's answer. The wrapper is put back when the test ends.
import type { TestContext } from 'node:test'
import type { ChatMediaRig } from '../../media/test/test-support/chat-media-rig'

type Accept = (...args: unknown[]) => Promise<{ ok: boolean; category?: string }>

export interface IntakeCall {
  /** Lets the call reach the parent (or answer its refusal). */
  release(): void
  /** Resolves once the call was made. */
  readonly made: Promise<void>
}

export interface IntakeHold {
  /** Every call so far, in order. */
  readonly calls: number
  /** The `n`th call (0-based): held until released when `held` was set for it. */
  call(n: number): IntakeCall
}

/** Wraps the intake: the calls whose index is in `held` wait for their release; those in `refuse` answer that category. */
export function holdIntake(t: TestContext, rig: ChatMediaRig, plan: { held?: number[]; refuse?: Record<number, string> }): IntakeHold {
  const intake = (rig.daemon.deps.media as unknown as { module: { intake: { accept: Accept } } }).module.intake
  const original = intake.accept
  const gates: { release: () => void; released: Promise<void>; made: Promise<void>; markMade: () => void }[] = []
  const gate = (n: number) => {
    while (gates.length <= n) {
      let release = () => {}
      let markMade = () => {}
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      const made = new Promise<void>((resolve) => {
        markMade = resolve
      })
      gates.push({ release, released, made, markMade })
    }
    return gates[n]
  }
  let calls = 0
  intake.accept = async (...args: unknown[]) => {
    const n = calls++
    const g = gate(n)
    g.markMade()
    if (plan.held?.includes(n)) await g.released
    const refused = plan.refuse?.[n]
    if (refused) return { ok: false, category: refused }
    return original.apply(intake, args)
  }
  t.after(() => {
    intake.accept = original
    for (const g of gates) g.release()
  })
  return {
    get calls() {
      return calls
    },
    call(n: number): IntakeCall {
      const g = gate(n)
      return { release: g.release, made: g.made }
    },
  }
}
