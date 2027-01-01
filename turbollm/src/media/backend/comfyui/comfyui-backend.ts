// The ComfyUI backend (MGEN-C-001.2, MGEN-C-014, MGEN-C-043.2, MGEN-C-050, MGEN-C-082, MGEN-C-106): renders a job as
// one prompt, marked as TurboLLM's own (`extra_data.turbollm`) so the gate node leaves the GPU hold to the queue
// (MGEN-C-034.6). It follows only its own prompts on its own websocket client ID, and removes the input it uploaded
// once the prompt has ended.
import { randomUUID } from 'node:crypto'
import { MODES, type Mode } from '../../domain/values'
import type { BackendAvailability, BackendEvent, BackendInputs, BackendJob, MediaBackend } from '../contract'
import { availabilityOf } from '../../domain/availability'
import { isAddressOnThisMachine } from '../../domain/shares-gpu-default'
import { thisMachineAddresses } from '../../shares-gpu'
import type { ComfyLauncher } from './comfy-launcher'
import { ComfyClient, type ComfyDeadlines, ComfyRefusal, ComfyUnreachable, type OutputFile, type UploadedInput } from './comfyui-client'
import { ComfySocket, type ComfyMessage } from './comfyui-socket'

export interface ComfySettings {
  url: string
  /** The setting "ComfyUI shares this computer's GPU", resolved. */
  sharesGpu: boolean
  startCommand: string
  workingFolder: string
}

interface PromptRun {
  jobId: string
  input: UploadedInput | null
  outputs: OutputFile[]
  nodes: Set<string>
  nodesTotal: number
}

/** ComfyUI's binary preview frame: event type 1, then the image format (1 JPEG, 2 PNG). */
const PREVIEW_EVENT = 1
const PREVIEW_MIME: Record<number, string> = { 1: 'image/jpeg', 2: 'image/png' }
/** Messages kept for a prompt not yet known; a prompt's first ones arrive before its /prompt answer at most. */
const MAX_EARLY_MESSAGES = 256

export class ComfyBackend implements MediaBackend {
  readonly kind = 'comfyui'
  readonly client: ComfyClient
  private readonly clientId = randomUUID()
  private readonly socket: ComfySocket
  private readonly listeners = new Set<(event: BackendEvent) => void>()
  private readonly prompts = new Map<string, PromptRun>()
  private readonly byJob = new Map<string, string>()
  private executing: string | null = null
  /** Messages about a prompt whose /prompt answer has not arrived yet (ComfyUI can start it first). */
  private readonly early = new Map<string, ComfyMessage[]>()
  /** The latest preview frame of such a prompt, so a fast first step still shows one once the prompt is known. */
  private readonly earlyPreview = new Map<string, Uint8Array>()

  constructor(
    private readonly settings: () => ComfySettings,
    private readonly launcher: ComfyLauncher,
    deadlines: ComfyDeadlines = {},
  ) {
    this.client = new ComfyClient(() => settings().url, deadlines)
    this.socket = new ComfySocket(() => this.client.socketUrl(this.clientId), {
      message: (message) => this.hear(message),
      binary: (bytes) => this.preview(bytes),
      lost: () => this.connectionLost(),
    })
  }

  async availability(): Promise<BackendAvailability> {
    const settings = this.settings()
    const health = settings.url.trim() === '' || this.launcher.isStarting() ? 'silent' : (await this.client.answers()) ? 'answers' : 'silent'
    const state = availabilityOf({
      backend: 'comfyui',
      address: settings.url,
      isLocal: isAddressOnThisMachine(settings.url, thisMachineAddresses()),
      startCommand: settings.startCommand,
      workingFolder: settings.workingFolder,
      health,
      isStarting: this.launcher.isStarting(),
    })
    return { state }
  }

  /** ComfyUI's node definition listing; a listing that cannot be read is none (MGWF-C-103, SF-26). */
  async nodeListing(signal: AbortSignal): Promise<Record<string, unknown> | null> {
    try {
      return await this.client.objectInfo(signal)
    } catch (error) {
      if (error instanceof Error) return null
      throw error
    }
  }

  /** Runs the start command and waits for ComfyUI to answer (MGEN-C-003). */
  async start(signal: AbortSignal): Promise<boolean> {
    const { startCommand, workingFolder } = this.settings()
    const outcome = await this.launcher.start({ command: startCommand, folder: workingFolder, answers: () => this.client.answers(), signal })
    return outcome === 'ready'
  }

  modes(): readonly Mode[] {
    return MODES
  }

  sharesGpu(): boolean {
    return this.settings().sharesGpu
  }

  subscribe(listener: (event: BackendEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Runs the graph the job's workflow fixed on it; a job with none fails before any upload or prompt (CHEF-C-071.3). */
  async accept(job: BackendJob, inputs: BackendInputs, workflow: unknown): Promise<void> {
    if (!hasFixedGraph(workflow)) {
      this.emit({ jobId: job.id, type: 'failure', category: 'backend_failed', detail: 'no workflow graph was fixed on the job' })
      return
    }
    await this.socket.open()
    const input = inputs.image ? await this.client.uploadImage(inputs.image.bytes, inputs.image.type) : null
    const graph = jobGraph(workflow, input)
    const promptId = await this.queue(job, graph, input)
    if (promptId === null) return
    this.prompts.set(promptId, { jobId: job.id, input, outputs: [], nodes: new Set(), nodesTotal: Object.keys(graph).length })
    this.byJob.set(job.id, promptId)
    const early = this.early.get(promptId) ?? []
    this.early.delete(promptId)
    for (const message of early) this.hear(message)
    const preview = this.earlyPreview.get(promptId)
    this.earlyPreview.delete(promptId)
    if (preview) this.preview(preview)
  }

  /** Queues the prompt; a prompt ComfyUI refuses ends the job as its failure and removes the upload (SB-11). A prompt
   *  ComfyUI never answered also removes the upload, then throws on as unreachable (CHEF-C-062). */
  private async queue(job: BackendJob, graph: unknown, input: UploadedInput | null): Promise<string | null> {
    try {
      return await this.client.queuePrompt(this.clientId, graph, { turbollm: { job: job.id } })
    } catch (error) {
      if (error instanceof ComfyUnreachable && input) this.removeInput(input)
      if (!(error instanceof ComfyRefusal)) throw error
      if (input) this.removeInput(input)
      this.emit({ jobId: job.id, type: 'failure', category: 'backend_failed', detail: error.message })
      return null
    }
  }

  async interrupt(jobId: string): Promise<void> {
    const promptId = this.byJob.get(jobId)
    if (!promptId) return
    if (this.executing === promptId) await this.client.interrupt()
    else await this.client.deleteQueued(promptId)
  }

  async remove(jobId: string): Promise<void> {
    const promptId = this.byJob.get(jobId)
    if (promptId) await this.client.deleteQueued(promptId)
  }

  close(): void {
    this.socket.close()
  }

  private hear(message: ComfyMessage): void {
    const promptId = typeof message.data.prompt_id === 'string' ? message.data.prompt_id : null
    if (!promptId) return
    const run = this.prompts.get(promptId)
    if (!run) {
      this.holdEarly(promptId, message)
      return
    }
    if (message.type === 'execution_start') this.executing = promptId
    else if (message.type === 'executing') this.executingNode(promptId, run, message.data.node)
    else if (message.type === 'progress') this.progress(run, message.data)
    else if (message.type === 'executed') run.outputs.push(...outputFiles(message.data.output))
    else if (message.type === 'execution_success') this.finish(promptId, run, () => this.succeeded(run))
    else if (message.type === 'execution_error') {
      const detail = String(message.data.exception_message ?? 'execution error')
      this.finish(promptId, run, () => this.emit({ jobId: run.jobId, type: 'failure', detail }))
    } else if (message.type === 'execution_interrupted') this.finish(promptId, run, () => undefined)
  }

  private holdEarly(promptId: string, message: ComfyMessage): void {
    if (message.type === 'execution_start' || message.type === 'executing') this.executing = promptId
    const held = this.early.get(promptId) ?? []
    if (held.length < MAX_EARLY_MESSAGES) held.push(message)
    this.early.set(promptId, held)
  }

  private executingNode(promptId: string, run: PromptRun, node: unknown): void {
    this.executing = promptId
    if (typeof node !== 'string') return
    if (run.nodes.size === 0) this.emit({ jobId: run.jobId, type: 'stage', stage: 'rendering' })
    run.nodes.add(node)
  }

  private progress(run: PromptRun, data: Record<string, unknown>): void {
    const step = Number(data.value)
    const total = Number(data.max)
    if (!Number.isFinite(step) || !Number.isFinite(total)) return
    this.emit({ jobId: run.jobId, type: 'progress', step, total, nodesDone: Math.max(1, run.nodes.size), nodesTotal: run.nodesTotal })
  }

  private preview(bytes: Uint8Array): void {
    if (!this.executing || bytes.length < 8) return
    const run = this.prompts.get(this.executing)
    if (!run) {
      this.earlyPreview.set(this.executing, bytes)
      return
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const mime = PREVIEW_MIME[view.getUint32(4)]
    if (view.getUint32(0) !== PREVIEW_EVENT || !mime) return
    this.emit({ jobId: run.jobId, type: 'preview', mime, data: bytes.subarray(8) })
  }

  private succeeded(run: PromptRun): void {
    this.emit({ jobId: run.jobId, type: 'stage', stage: 'saving' })
    const outputs = run.outputs.map((file) => ({
      name: file.filename,
      declaredType: declaredType(file.filename),
      open: () => this.client.view(file),
    }))
    this.emit({ jobId: run.jobId, type: 'outputs', outputs })
  }

  /** The prompt ended: report it, forget it, and remove the input it used. */
  private finish(promptId: string, run: PromptRun, report: () => void): void {
    this.prompts.delete(promptId)
    this.byJob.delete(run.jobId)
    if (this.executing === promptId) this.executing = null
    report()
    if (run.input) this.removeInput(run.input)
  }

  private removeInput(input: UploadedInput): void {
    this.client.deleteInput(input).catch((error: unknown) => console.warn(`[media] removing ComfyUI input ${input.name} failed: ${String(error)}`))
  }

  /** The websocket closed under running prompts: they cannot be followed, so each fails as unreachable. */
  private connectionLost(): void {
    for (const [promptId, run] of [...this.prompts]) {
      this.finish(promptId, run, () => this.emit({ jobId: run.jobId, type: 'failure', category: 'backend_unreachable', detail: 'lost the connection to ComfyUI' }))
    }
  }

  private emit(event: BackendEvent): void {
    for (const listener of this.listeners) listener(event)
  }
}

function outputFiles(output: unknown): OutputFile[] {
  if (output === null || typeof output !== 'object') return []
  const lists = Object.values(output as Record<string, unknown>).filter(Array.isArray) as unknown[][]
  return lists.flat().flatMap((entry) => {
    const file = entry as Partial<OutputFile>
    return typeof file.filename === 'string' ? [{ filename: file.filename, subfolder: file.subfolder ?? '', type: file.type ?? 'output' }] : []
  })
}

function declaredType(filename: string): string {
  const extension = filename.split('.').pop()?.toLowerCase() ?? ''
  const types: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm' }
  return types[extension] ?? 'application/octet-stream'
}

type JobGraph = Record<string, { class_type: string; inputs: Record<string, unknown> }>

interface FixedWorkflow {
  graph: JobGraph
  inputImageTargets?: [string, string][]
}

function hasFixedGraph(workflow: unknown): workflow is FixedWorkflow {
  const graph = (workflow as { graph?: unknown } | null)?.graph
  return graph !== null && typeof graph === 'object'
}

/** The graph fixed on the job at acceptance (MGWF-C-106) with the uploaded image's ComfyUI name written into each
 *  input image target (MGWF-C-065.2). */
function jobGraph(fixed: FixedWorkflow, input: UploadedInput | null): JobGraph {
  const graph = structuredClone(fixed.graph)
  if (input) for (const [node, name] of fixed.inputImageTargets ?? []) if (graph[node]) graph[node].inputs[name] = input.name
  return graph
}
