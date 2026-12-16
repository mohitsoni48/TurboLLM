// The microphone's raw samples, taken straight from the audio graph: shared by dictation (recorder.ts) and the open
// microphone of a voice conversation (mic-session.ts).
//
// Graph: source → capture node → muted gain → speakers. A node nothing pulls from is not run at all in some browsers,
// and without the mute the user would hear their own microphone.

/** Samples per block from the audio thread: about 43 ms at 48 kHz. */
export const CAPTURE_CHUNK = 2048

/** Where captured blocks go: a callback on the page, or a port whose other end is held by a worker. A port is handed
 *  to the worklet itself, so blocks travel from the audio thread to the worker without touching the page's thread. */
export type CaptureSink = ((block: Float32Array) => void) | MessagePort

// Runs on the audio thread. It only collects: a block of input, mixed to mono, posted once CAPTURE_CHUNK samples are
// in, to the port the page transferred to it if there is one, else to its own port. Kept as a string because a
// worklet module is loaded by URL and this way it needs no file of its own.
export const CAPTURE_WORKLET = `
class TurboLLMCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(${CAPTURE_CHUNK})
    this.fill = 0
    this.out = this.port
    this.port.onmessage = (e) => { if (e.ports[0]) this.out = e.ports[0] }
  }
  process(inputs) {
    const input = inputs[0]
    if (!input || input.length === 0) return true
    const frames = input[0].length
    for (let i = 0; i < frames; i++) {
      let sample = 0
      for (let c = 0; c < input.length; c++) sample += input[c][i]
      this.buffer[this.fill++] = sample / input.length
      if (this.fill === this.buffer.length) {
        this.out.postMessage(this.buffer, [this.buffer.buffer])
        this.buffer = new Float32Array(${CAPTURE_CHUNK})
        this.fill = 0
      }
    }
    return true
  }
}
registerProcessor('turbollm-capture', TurboLLMCapture)
`

const workletModules = new WeakMap<BaseAudioContext, Promise<boolean>>()

/** Connects [source] to a capture node whose blocks go to [sink], and answers that node. */
export async function connectCapture(ctx: AudioContext, source: AudioNode, sink: CaptureSink): Promise<AudioNode> {
  const mute = ctx.createGain()
  mute.gain.value = 0
  mute.connect(ctx.destination)
  const node = (await workletNode(ctx, sink)) ?? scriptNode(ctx, sink)
  source.connect(node)
  node.connect(mute)
  return node
}

async function workletNode(ctx: AudioContext, sink: CaptureSink): Promise<AudioNode | null> {
  if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') return null
  if (!(await workletModuleLoaded(ctx))) return null
  const node = new AudioWorkletNode(ctx, 'turbollm-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 })
  if (typeof sink === 'function') node.port.onmessage = (e: MessageEvent<Float32Array>) => sink(e.data)
  else node.port.postMessage(sink, [sink])
  return node
}

function workletModuleLoaded(ctx: AudioContext): Promise<boolean> {
  let loaded = workletModules.get(ctx)
  if (!loaded) {
    loaded = addWorkletModule(ctx)
    workletModules.set(ctx, loaded)
  }
  return loaded
}

async function addWorkletModule(ctx: AudioContext): Promise<boolean> {
  const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'text/javascript' }))
  try {
    await ctx.audioWorklet.addModule(url)
    return true
  } catch {
    return false // a page policy that forbids blob: scripts: fall back to the ScriptProcessor
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** The deprecated ancestor of the worklet, still in every browser: it runs on the page's own thread, which is fine
 *  for collecting samples. */
function scriptNode(ctx: AudioContext, sink: CaptureSink): AudioNode {
  const node = ctx.createScriptProcessor(CAPTURE_CHUNK, 1, 1)
  node.onaudioprocess = (e) => deliver(sink, new Float32Array(e.inputBuffer.getChannelData(0)))
  return node
}

function deliver(sink: CaptureSink, block: Float32Array): void {
  if (typeof sink === 'function') sink(block)
  else sink.postMessage(block, [block.buffer])
}
