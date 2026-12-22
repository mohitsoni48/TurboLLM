// The classifier state line of Settings > Media generation (MGNB-C-012, MGNB-C-105, MGNB-C-106) against every case of
// vector mgnb_classifier_state. The web half is the pure `classifierLine` of the seam plan (section 2,
// classifier-line.ts): from the status's `nsfw.classifier` block (section 5.1) it picks the line key, the state key, the
// count, the machine and the help key. Each case's input is first put into that block the way the daemon publishes it
// (the plan's wire contract: off while judging is not wanted, unavailable over any backlog (SF-9), checking with the
// count while items are left, else ready; on a forwarding device the host's state naming the host, or unreachable).
import { describe, expect, it } from 'vitest'
import { loadVectors, vectorTestName } from '../../test/mgnb-spec'
import type { ClassifierStatusWire } from '../../test/mgnb-wire'
import { classifierLine } from './classifier-line'

interface HostInput {
  device: 'media_host'
  judging_wanted: boolean
  classifier: 'available' | 'unavailable'
  backlog: number
}

interface ForwardingInput {
  device: 'forwarding'
  machine: string
  host_reachable: boolean
  host: HostInput
}

interface LineExpect {
  line: string
  state: string
  count: number | null
  machine: string | null
  help: string
}

const vectors = loadVectors<HostInput | ForwardingInput, LineExpect>('mgnb_classifier_state')

/** The state a media host publishes (plan section 2, classifier-state.ts, and SF-9). */
function hostState(host: HostInput): Pick<ClassifierStatusWire, 'state' | 'count'> {
  if (!host.judging_wanted) return { state: 'off', count: null }
  if (host.classifier === 'unavailable') return { state: 'unavailable', count: null }
  if (host.backlog > 0) return { state: 'checking', count: host.backlog }
  return { state: 'ready', count: null }
}

/** The `nsfw.classifier` block of the status for one case's input. */
function statusOf(input: HostInput | ForwardingInput): ClassifierStatusWire {
  if (input.device === 'media_host') return { ...hostState(input), machine: null, forwarded: false }
  if (!input.host_reachable) return { state: 'unreachable', count: null, machine: input.machine, forwarded: true }
  return { ...hostState(input.host), machine: input.machine, forwarded: true }
}

describe('vector mgnb_classifier_state', () => {
  it('loads all 10 cases', () => {
    expect(vectors.cases.map((entry) => entry.id)).toEqual(Array.from({ length: 10 }, (_, index) => `cs-${String(index + 1).padStart(3, '0')}`))
  })

  for (const entry of vectors.cases) {
    it(vectorTestName(vectors, entry), () => {
      const line = classifierLine(statusOf(entry.input))
      expect({ line: line.line, state: line.state, count: line.count, machine: line.machine, help: line.help }).toEqual(entry.expect)
    })
  }
})
