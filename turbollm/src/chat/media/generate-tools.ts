// The generate tools of one chat turn (MGCH-C-001-007, MGCH-C-101, MGCH-C-102): a call checks its fields and input
// image, submits its job with the reply as its origin and the request key `chat:<chat>:<reply>:<call>` (SF-25), puts a
// generation part in the reply after the text written before it, and parks the turn until the job ends (Stop cancels
// it); the model then reads the structured result. A refusal makes no job; a setup refusal also leaves a setup part.
// A call that never ran is placed in the reply as not run, and a tool whose call expired or was declined is withheld
// for the rest of the turn (MGCH-C-090 to MGCH-C-092, MGCH-C-113).
import type { Deps } from '../../deps'
import type { NotRunReason, NotRunTurnTool } from '../../tools/not-run-tool'
import type { ToolDefinition } from '../../tools/tool-registry'
import type { TurnToolCall, TurnToolOutcome } from '../../tools/turn-tool'
import type { EmitSink } from '../emit-sink'
import type { ChatMediaPort } from './chat-media-port'
import { logGenerationJob } from './chat-media-log'
import { generationFields } from './domain/generation-fields'
import type { GenerationPart } from './domain/generation-part'
import { isSetupCategory } from './domain/setup-card'
import { generateCallMode, hasInputImage } from './domain/tool-call'
import { generateToolDefinition } from './domain/tool-definitions'
import { GENERATE_TOOLS, type GenerateToolName } from './domain/tool-names'
import { offeredGenerateTools, type TurnToolSettings } from './domain/tool-offer'
import { type EndedJob, toolResultFor } from './domain/tool-result'
import { addPart, placeCall } from './generation-parts-store'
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

/** What the turn's generate tools share, and what dies with the turn: the tools withheld for its rest, and the calls
 *  that submitted, by position, so two calls never share a job (MGCH-R20-SB-9). */
class GenerateTurnState {
  readonly withheld = new Set<GenerateToolName>()
  private readonly usedKeys = new Set<string>()
  private submitted = 0

  /** The key a submitting call's request key and part ID name it by: its call ID, or, when the engine sent no ID or one
   *  an earlier call's key already holds, the ID with the first free position from the call's own among the turn's
   *  submissions, so no two calls of the reply ever share a key. */
  callKey(callId: string): string {
    this.submitted += 1
    let key = callId
    for (let position = this.submitted; key === '' || this.usedKeys.has(key); position += 1) key = `${callId}#${position}`
    this.usedKeys.add(key)
    return key
  }
}

/** The turn's generate tools, and the end of their job follow, called once the turn has ended. */
export function chatGenerateTools(d: Deps, port: ChatMediaPort | null, turn: GenerateTurn): { tools: NotRunTurnTool[]; close: () => void } {
  const settings: TurnToolSettings = { chatAllowsTools: true, modelSupportsTools: true, allowedTools: null, hasMediaGenerate: turn.mayGenerate }
  const offered = port ? offeredGenerateTools(settings, new Set()) : []
  if (!port || offered.length === 0) return { tools: [], close: () => {} }
  let follower: JobFollower | null = null
  const follow = () => {
    follower ??= new JobFollower(port)
    return follower
  }
  const state = new GenerateTurnState()
  const tools = offered.map((name): NotRunTurnTool => ({
    name,
    definition: () => generateCatalogTool(name),
    run: (args, signal, call) => generateCall(d, port, turn, follow, { name, args, signal, call, key: state.callKey(call?.id ?? '') }),
    withheldResult: () => (offeredGenerateTools(settings, state.withheld).includes(name) ? null : withheldResult(name)),
    awaitingApproval: (call) => placeCall(d.db, turn.replyId, call),
    notRun: (call, reason) => {
      placeCall(d.db, turn.replyId, call)
      if (withholds(reason)) state.withheld.add(name)
    },
  }))
  return { tools, close: () => follower?.close() }
}

/** A call that expired or was declined withholds its tool for the rest of the turn (MGCH-C-092). */
function withholds(reason: NotRunReason): boolean {
  return reason === 'expired' || reason === 'declined'
}

/** What the model reads for a call to a generate tool withheld for the rest of the turn (MGCH-R20-SF-3). */
function withheldResult(name: GenerateToolName): string {
  return `${name} is not available for the rest of this turn; the call was not run.`
}

interface GenerateCall {
  name: string
  args: Record<string, unknown>
  signal: AbortSignal
  call: TurnToolCall | undefined
  /** The call's key within the turn (GenerateTurnState.callKey). */
  key: string
}

/** A call's checked request: the submission body and input image, what its part records, and its request key. */
interface CheckedCall {
  body: Record<string, unknown>
  image: Uint8Array | null
  requested: Record<string, unknown>
  requestKey: string
}

async function checkCall(d: Deps, port: ChatMediaPort, turn: GenerateTurn, call: GenerateCall): Promise<CheckedCall | TurnToolOutcome> {
  const { args } = call
  const mode = generateCallMode(call.name, args)
  const { fields, failures } = generationFields(args, await port.sizePresets(mode, args))
  if (failures.length > 0) return refused(port, 'invalid_input', failures)
  const inputRef = hasInputImage(args) ? String(args.input_image).trim() : null
  const image = inputRef ? await referenceBytes(d.db, port, turn.convId, inputRef) : null
  if (inputRef && !image) return refused(port, 'invalid_input', [{ field: 'input_image', rule: 'must name an image of this chat' }])
  const requestKey = `chat:${turn.convId}:${turn.replyId}:${call.key}`
  const requested = { mode, prompt: typeof args.prompt === 'string' ? args.prompt : '', ...fields }
  const body = { ...requested, origin: { kind: 'chat', conversation: turn.convId, message: turn.replyId }, request_key: requestKey }
  return { body, image, requested: { ...requested, ...(inputRef ? { input_image: inputRef } : {}) }, requestKey }
}

async function generateCall(d: Deps, port: ChatMediaPort, turn: GenerateTurn, follow: () => JobFollower, call: GenerateCall): Promise<TurnToolOutcome> {
  const checked = await checkCall(d, port, turn, call)
  if ('result' in checked) return checked
  const follower = follow()
  const outcome = await port.accept(checked.body, checked.image, turn.identity)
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

function partOf(port: ChatMediaPort, call: GenerateCall, checked: CheckedCall, outcome: Awaited<ReturnType<ChatMediaPort['accept']>>): GenerationPart {
  const callId = call.call?.id
  return {
    partId: `part-${call.call ? call.key : checked.requestKey}`,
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
