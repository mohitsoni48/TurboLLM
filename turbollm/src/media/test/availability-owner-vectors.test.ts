// vector chef_availability_owner (chat-engine-fixes CHEF-C-080 to CHEF-C-082, CHEF-C-108) against the one
// availability owner of the seam plan (section 3.10): `new AvailabilityOwner(events)` in
// src/media/availability-owner.ts, `observe(view, startedAt?)` records an observation and publishes mgen.availability
// when the state differs from the held one, ignoring an answer whose probe started before the last recorded one
// (CHEF-PLAN-SF-8, CHEF-C-082), and `current()` answers the held view. The observation's start time argument is this
// test's reading of the plan's "an answer whose probe started before the last recorded observation"; the plan names
// the method and the rule, not the parameter. The module does not exist on the base.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { chefCases } from '../../chat/test/test-support/chef-vectors'
import { plannedExport, plannedModule } from '../../chat/test/test-support/planned-module'

interface Observation {
  by: string
  state: string
  started?: number
}

interface OwnerExpect {
  published: string[]
  publisher: string | null
  read_answers: string
  ignored: string[]
}

interface Owner {
  observe(view: { state: string }, startedAt?: number): void
  current(): { state: string } | null
}

describe('vector chef_availability_owner', () => {
  for (const c of chefCases<{ last: string; observations: Observation[] }, OwnerExpect>('chef_availability_owner')) {
    it(`${c.id} ${c.note}`, async () => {
      const module = await plannedModule<Record<string, unknown>>(new URL('../availability-owner.ts', import.meta.url), '3.10')
      const AvailabilityOwner = plannedExport<new (events: { publish(event: { name: string; data: { state: string } }): void }) => Owner>(module, 'AvailabilityOwner', '3.10')
      const published: { name: string; state: string }[] = []
      const owner = new AvailabilityOwner({ publish: (event) => published.push({ name: event.name, state: event.data.state }) })
      owner.observe({ state: c.input.last }, 0)
      published.length = 0

      const ignored: string[] = []
      for (const observation of c.input.observations) {
        const before = owner.current()?.state
        owner.observe({ state: observation.state }, observation.started)
        const after = owner.current()?.state
        if (after !== observation.state) {
          assert.equal(after, before, `${observation.by}: an ignored answer leaves the held state`)
          ignored.push(observation.by)
        }
      }

      assert.deepEqual(
        { published: published.map((p) => p.state), names: [...new Set(published.map((p) => p.name))], read_answers: owner.current()?.state, ignored },
        { published: c.expect.published, names: c.expect.published.length ? ['mgen.availability'] : [], read_answers: c.expect.read_answers, ignored: c.expect.ignored },
      )
    })
  }
})
