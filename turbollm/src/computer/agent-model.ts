// The model of a run: the one in the primary slot on this machine. A linked machine's models and the routine pool are
// never consulted, and nothing here loads, stops or switches a model. Requests are made without the daemon's deps, so
// no run content reaches the request log.
import { type ChatUpstream, callChatUpstream } from '../chat/chat-upstream'
import type { Deps } from '../deps'
import { engineModelAlias } from '../engines/compat'
import { isTextClassifier } from '../models/text-classifier'
import type { AgentModel, ModelInput, ModelReply, PrimaryModel } from './ports'

interface ChatResponse {
  choices?: { message?: { content?: string | null; tool_calls?: { function?: { name?: string; arguments?: string } }[] } }[]
}

function replyOf(response: ChatResponse): ModelReply {
  const message = response.choices?.[0]?.message
  const toolCalls = (message?.tool_calls ?? []).map((call) =>
    ({ name: call.function?.name ?? '', arguments: call.function?.arguments ?? '' }))
  return { content: message?.content ?? '', toolCalls }
}

function primaryOf(d: Deps): PrimaryModel | null {
  const status = d.manager.status()
  if (status.state !== 'running' || !status.model) return null
  const entry = d.scanner.get(status.model.key)
  const chat = !entry || !(isTextClassifier(entry) || entry.embedding)
  return { key: status.model.key, name: status.model.name, chat, vision: status.model.vision === true }
}

/** The primary model's own engine. Never a Turbo Link host: no requested model is ever named. */
function primaryUpstream(d: Deps): ChatUpstream {
  const { model } = d.manager.status()
  const target = d.manager.target()
  if (!model || !target) throw new Error('The model is not loaded.')
  const options = d.manager.currentOpts()
  const engineKind = options?.engine.kind ?? d.registry?.active()?.kind ?? ''
  const modelField = engineModelAlias(engineKind, options?.modelPath) ?? model.key
  return { modelField, modelName: model.name, ctxMax: model.ctx ?? 0, target, engineKind }
}

async function complete(d: Deps, input: ModelInput, signal: AbortSignal): Promise<ModelReply> {
  const upstream = primaryUpstream(d)
  const body = { model: upstream.modelField, messages: input.messages, tools: input.tools, tool_choice: 'auto', stream: false }
  d.manager.generationStart()
  try {
    const response = await callChatUpstream(upstream, body, signal)
    if (!response.ok) throw new Error(`The engine answered HTTP ${response.status}.`)
    return replyOf(await response.json() as ChatResponse)
  } finally {
    d.manager.generationEnd()
  }
}

export function createAgentModel(d: Deps): AgentModel {
  return {
    primary: () => primaryOf(d),
    complete: (input, signal) => complete(d, input, signal),
    hold: () => d.manager.hold(),
    onLost: (listener) => d.manager.onUnload(listener),
  }
}
