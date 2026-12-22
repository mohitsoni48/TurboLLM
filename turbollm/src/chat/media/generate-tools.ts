// The generate tools of one chat turn (MGCH-C-001-007, MGCH-C-101, MGCH-C-102): a call checks its fields and input
// image, submits its job with the reply as its origin and the request key `chat:<chat>:<reply>:<call>` (SF-25), puts a
// generation part in the reply after the text written before it, and parks the turn until the job ends (Stop cancels
// it); the model then reads the structured result. A refusal makes no job; a setup refusal also leaves a setup part.
import type { Deps } from '../../deps'
import type { ToolDefinition } from '../../tools/tool-registry'
import type { TurnTool } from '../../tools/turn-tool'

type TurnToolCall = NonNullable<Parameters<TurnTool['run']>[2]>
type TurnToolOutcome = Awaited<ReturnType<TurnTool['run']>>
import type { EmitSink } from '../emit-sink'
import type { ChatMediaPort } from './chat-media-port'
import { logGenerationJob } from './chat-media-log'
import { generationFields } from './domain/generation-fields'
import type { GenerationPart } from './domain/generation-part'
import { isSetupCategory } from './domain/setup-card'
import { generateCallMode, hasInputImage } from './domain/tool-call'
import { generateToolDefinition } from './domain/tool-definitions'
import { GENERATE_TOOLS, type GenerateToolName } from './domain/tool-names'
import { offeredGenerateTools } from './domain/tool-offer'
import { type EndedJob, toolResultFor } from './domain/tool-result'
import { addPart } from './generation-parts-store'
import { referenceBytes } from './input-image'
import { JobFollower, type PartEnd, streamPartJob } from './part-stream'
import { settlePart } from './part-settle'

/** The turn the tools generate for. */
export interface GenerateTurn {
  convId: string
  replyId: string
  /** The identity of the credential the turn was sent with. */
  identity: string
  mayGenerate: boolean
  emit: EmitSink
}

/** A generate tool as Tool Permissions and a chat's allowed tools list it. */
export function generateCatalogTool(name: GenerateToolName): ToolDefinition {
  const { description, parameters } = generateToolDefinition(name)
  return { type: 'function', function: { name, description, parameters } }
}

/** The catalogue entries of both generate tools. */
export const GENERATE_CATALOG_TOOLS: readonly ToolDefinition[] = GENERATE_TOOLS.map(generateCatalogTool)

/** The turn's generate tools, and the end of their job follow, called once the turn has ended. */
export function chatGenerateTools(d: Deps, port: ChatMediaPort | null, turn: GenerateTurn): { tools: TurnTool[]; close: () => void } {
  const offered = port ? offeredGenerateTools({ chatAllowsTools: true, modelSupportsTools: true, allowedTools: null, hasMediaGenerate: turn.mayGenerate }) : []
  if (!port || offered.length === 0) return { tools: [], close: () => {} }
  let follower: JobFollower | null = null
  const follow = () => {
    follower ??= new JobFollower(port)
    return follower
  }
  const tools = offered.map((name): TurnTool => ({
    name,
    definition: () => generateCatalogTool(name),
    run: (args, signal, call) => generateCall(d, port, turn, follow, { name, args, signal, call }),
  }))
  return { tools, close: () => follower?.close() }
}

interface GenerateCall {
  name: string
  args: Record<string, unknown>
  signal: AbortSignal
  call: TurnToolCall | undefined
}

type Intake = Awaited<ReturnType<ChatMediaPort['intake']>>

/** A call's checked request: its submission, what its part records, and its request key. */
interface CheckedCall {
  request: Extract<Intake, { ok: true }>['request']
  requested: Record<string, unknown>
  requestKey: string
}

async function checkCall(d: Deps, port: ChatMediaPort, turn: GenerateTurn, call: GenerateCall): Promise<CheckedCall | TurnToolOutcome> {
  const { args } = call
  const { fields, failures } = generationFields(args)
  if (failures.length > 0) return refused(port, 'invalid_input', failures)
  const inputRef = hasInputImage(args) ? String(args.input_image).trim() : null
  const image = inputRef ? await referenceBytes(d.db, port, turn.convId, inputRef) : null
  if (inputRef && !image) return refused(port, 'invalid_input', [{ field: 'input_image', rule: 'must name an image of this chat' }])
  const requestKey = `chat:${turn.convId}:${turn.replyId}:${call.call?.id ?? ''}`
  const requested = { mode: generateCallMode(call.name, args), prompt: typeof args.prompt === 'string' ? args.prompt : '', ...fields }
  const intake = await port.intake({ ...requested, origin: { kind: 'chat', conversation: turn.convId, message: turn.replyId }, request_key: requestKey }, image)
  if (!intake.ok) return refused(port, 'invalid_input', intake.fields)
  return { request: intake.request, requested: { ...requested, ...(inputRef ? { input_image: inputRef } : {}) }, requestKey }
}

async function generateCall(d: Deps, port: ChatMediaPort, turn: GenerateTurn, follow: () => JobFollower, call: GenerateCall): Promise<TurnToolOutcome> {
  const checked = await checkCall(d, port, turn, call)
  if ('result' in checked) return checked
  const follower = follow()
  const outcome = await port.submit(checked.request, turn.identity)
  if (!outcome.ok && !isSetupCategory(outcome.category)) return refused(port, outcome.category, outcome.fields ?? [], outcome.machine)
  const part = partOf(port, call, checked, outcome)
  d.db.transaction(() => {
    addPart(d.db, turn.replyId, part, call.call?.replyText ?? '')
    if (part.jobId) port.referenceJob(turn.replyId, part.jobId, port.status(part.jobId)?.media_ids ?? [])
  })
  await turn.emit({ event: 'part_added', data: { partId: part.partId, jobId: part.jobId, origin: 'tool', state: part.lastState, ...(part.refusal ? { refusal: part.refusal } : {}) } })
  if (!outcome.ok) return refused(port, outcome.category, [], outcome.machine)
  logGenerationJob(d, outcome.id, 'auto', String(checked.requested.prompt))
  const jobId = outcome.id
  const settle = async () => {
    const end = await streamPartJob(follower, turn.emit, part.partId, jobId, call.signal)
    settlePart(d.db, turn.replyId, part.partId, jobId, end)
    return { result: JSON.stringify(toolResultFor({ job: endedJob(port, jobId, end) })) }
  }
  return { result: JSON.stringify({ status: outcome.state, job_id: jobId }), settle }
}

function partOf(port: ChatMediaPort, call: GenerateCall, checked: CheckedCall, outcome: Awaited<ReturnType<ChatMediaPort['submit']>>): GenerationPart {
  const callId = call.call?.id
  return {
    partId: `part-${callId ?? checked.requestKey}`,
    origin: 'tool',
    ...(callId ? { toolCallId: callId } : {}),
    kind: 'owning',
    jobId: outcome.ok ? outcome.id : null,
    lastState: outcome.ok ? outcome.state : 'refused',
    requested: checked.requested,
    mediaItems: [],
    refusal: outcome.ok ? null : { category: outcome.category, reason: port.refusalBody(outcome.category, { machine: outcome.machine }).error.reason },
    requestKey: checked.requestKey,
  }
}

function refused(port: ChatMediaPort, category: string, failures: readonly { field: string; rule: string }[], machine?: string): TurnToolOutcome {
  const reason = port.refusalBody(category, { machine, ...(failures.length ? { fields: [...failures] } : {}) }).error.reason
  const fields = failures.length ? failures.map((f) => f.field) : undefined
  return { result: JSON.stringify(toolResultFor({ refusal: { category, reason, ...(fields ? { fields } : {}) } })), error: reason }
}

function endedJob(port: ChatMediaPort, jobId: string, end: PartEnd): EndedJob {
  const record = port.status(jobId)?.record
  return {
    id: jobId,
    state: end.state as EndedJob['state'],
    workflow: record?.workflow ?? null,
    resolved: record?.resolved,
    media: end.mediaItems.map((item) => ({ id: item.id, type: item.type, width: item.width, height: item.height, ...(item.type === 'video' && item.durationS !== null ? { duration_s: item.durationS } : {}) })),
    category: end.category,
    reason: end.reason,
  }
}
