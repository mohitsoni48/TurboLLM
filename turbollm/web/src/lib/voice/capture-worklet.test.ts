// jsdom has no Web Audio. The capture graph is checked against a hand-rolled AudioContext and AudioWorkletNode: which
// nodes are made, how they are wired, and where the captured blocks go. The worklet's own audio-thread code needs a
// browser.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CAPTURE_CHUNK, CAPTURE_WORKLET, connectCapture } from './capture-worklet'

class FakeNode {
  connect = vi.fn()
  disconnect = vi.fn()
  gain = { value: 1 }
  onaudioprocess: ((e: { inputBuffer: { getChannelData: (c: number) => Float32Array } }) => void) | null = null
}

class FakeWorkletNode extends FakeNode {
  static made: FakeWorkletNode[] = []
  port = { postMessage: vi.fn(), onmessage: null as ((e: { data: Float32Array }) => void) | null }
  constructor(readonly ctx: unknown, readonly name: string, readonly options: unknown) {
    super()
    FakeWorkletNode.made.push(this)
  }
}

class FakeAudioContext {
  destination = {}
  processor = new FakeNode()
  audioWorklet: { addModule: ReturnType<typeof vi.fn> } | undefined = { addModule: vi.fn(async () => {}) }
  createGain = vi.fn(() => new FakeNode())
  createScriptProcessor = vi.fn(() => this.processor)
}

const asContext = (ctx: FakeAudioContext) => ctx as unknown as AudioContext
const asSource = (node: FakeNode) => node as unknown as AudioNode

function fakePort() {
  return { postMessage: vi.fn() } as unknown as MessagePort & { postMessage: ReturnType<typeof vi.fn> }
}

beforeEach(() => {
  FakeWorkletNode.made = []
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode)
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:capture'), revokeObjectURL: vi.fn() })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('connectCapture', () => {
  it('wires source to the capture node to a muted gain to the speakers', async () => {
    const ctx = new FakeAudioContext()
    const source = new FakeNode()

    const node = await connectCapture(asContext(ctx), asSource(source), () => {})

    const mute = ctx.createGain.mock.results[0].value as FakeNode
    expect(mute.gain.value).toBe(0)
    expect(mute.connect).toHaveBeenCalledWith(ctx.destination)
    expect(source.connect).toHaveBeenCalledWith(node)
    expect((node as unknown as FakeNode).connect).toHaveBeenCalledWith(mute)
  })

  it('adds the worklet module once per audio context', async () => {
    const ctx = new FakeAudioContext()
    const other = new FakeAudioContext()

    await connectCapture(asContext(ctx), asSource(new FakeNode()), () => {})
    await connectCapture(asContext(ctx), asSource(new FakeNode()), () => {})
    await connectCapture(asContext(other), asSource(new FakeNode()), () => {})

    expect(ctx.audioWorklet!.addModule).toHaveBeenCalledTimes(1)
    expect(other.audioWorklet!.addModule).toHaveBeenCalledTimes(1)
    expect(FakeWorkletNode.made).toHaveLength(3)
  })

  it('hands each block from the worklet to a callback sink', async () => {
    const ctx = new FakeAudioContext()
    const blocks: Float32Array[] = []

    await connectCapture(asContext(ctx), asSource(new FakeNode()), (block) => blocks.push(block))
    const block = new Float32Array(CAPTURE_CHUNK).fill(0.5)
    FakeWorkletNode.made[0].port.onmessage?.({ data: block })

    expect(blocks).toEqual([block])
  })

  it('transfers a MessagePort sink to the worklet so blocks bypass the page', async () => {
    const ctx = new FakeAudioContext()
    const sink = fakePort()

    await connectCapture(asContext(ctx), asSource(new FakeNode()), sink)

    const node = FakeWorkletNode.made[0]
    expect(node.port.postMessage).toHaveBeenCalledWith(sink, [sink])
    expect(node.port.onmessage).toBeNull()
  })

  it('falls back to a ScriptProcessor when the context has no worklet support', async () => {
    const ctx = new FakeAudioContext()
    ctx.audioWorklet = undefined
    const blocks: Float32Array[] = []

    const node = await connectCapture(asContext(ctx), asSource(new FakeNode()), (block) => blocks.push(block))
    ctx.processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array([0.1, 0.2]) } })

    expect(node).toBe(ctx.processor)
    expect(ctx.createScriptProcessor).toHaveBeenCalledWith(CAPTURE_CHUNK, 1, 1)
    expect(blocks).toEqual([new Float32Array([0.1, 0.2])])
  })

  it('falls back to a ScriptProcessor when the page forbids the worklet module', async () => {
    const ctx = new FakeAudioContext()
    ctx.audioWorklet!.addModule.mockRejectedValue(new Error('blocked by policy'))

    const node = await connectCapture(asContext(ctx), asSource(new FakeNode()), () => {})

    expect(node).toBe(ctx.processor)
  })

  it('posts a ScriptProcessor block to a MessagePort sink, transferring its buffer', async () => {
    const ctx = new FakeAudioContext()
    ctx.audioWorklet = undefined
    const sink = fakePort()

    await connectCapture(asContext(ctx), asSource(new FakeNode()), sink)
    ctx.processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array([0.3]) } })

    const [block, transfer] = sink.postMessage.mock.calls[0] as [Float32Array, ArrayBuffer[]]
    expect(block).toEqual(new Float32Array([0.3]))
    expect(transfer).toEqual([block.buffer])
  })
})

describe('the worklet source', () => {
  it('collects CAPTURE_CHUNK samples per block and can forward them to a transferred port', () => {
    expect(CAPTURE_CHUNK).toBe(2048)
    expect(CAPTURE_WORKLET).toContain(`new Float32Array(${CAPTURE_CHUNK})`)
    expect(CAPTURE_WORKLET).toContain("registerProcessor('turbollm-capture'")
    expect(CAPTURE_WORKLET).toContain('e.ports[0]')
  })
})
