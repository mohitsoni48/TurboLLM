// The tool approvals group: the tools the chat loop offers, and the answer to a pending tool-call approval (the shared
// approval gate, execute-with-approval.ts, and a Code session's ask-mode approvals under its conversation's id). The
// approve route's refusals run in the base commit's order: body shape, conversation, always-ask, Code conversation,
// MCP and run_python, then the decision's own bar. Invariant: the policy write happens before resolveToolApproval.
import type { Context, Hono } from 'hono'
import { grantKind, hostGate, isLocalOrAuthenticated, resolveKey } from '../../auth'
import type { Deps } from '../../deps'
import { isSandboxEnabled } from '../../sandbox/gate'
import { pendingToolApprovalName, resolveToolApproval } from '../../tools/approval-gate'
import { ALWAYS_ASK_TOOLS } from '../../tools/tool-policy'
import { isMcpToolName, MCP_APPROVAL_REFUSED_MESSAGE } from '../../tools/tool-registry'
import { nonStringField } from '../../util/string-fields'
import type { Conversation } from '../db'
import { chatError, conversationNotFound, readChatBody } from './chat-route-support'

type Decision = 'allow' | 'deny' | 'allow_chat' | 'always_allow'

/** One approval answer: which pending call, about which tool, what was decided. */
interface Approval {
  convId: string
  callKey: string
  toolName: string
  decision: Decision
}

const DECISIONS: readonly string[] = ['allow', 'deny', 'allow_chat', 'always_allow']
const CODE_APPROVAL_REFUSED_MESSAGE = 'Allowing a Code tool call requires a valid API key from a non-host device.'
const RUN_PYTHON_APPROVAL_REFUSED_MESSAGE = 'Allowing a Python run requires a valid API key from a non-host device.'
const DENIED_TOOL_CHAT_ALLOW_REFUSED = 'This tool is set to Deny in Tool Permissions. Allowing it for a chat requires a valid API key from a non-host device.'

export function registerToolApprovalRoutes(app: Hono, d: Deps): void {
  // The tools available to the chat loop, name and description only: what Tool Permissions renders.
  app.get('/api/v1/tools', async (c) => {
    const defs = d.tools ? await d.tools.buildToolDefinitions({ sandbox: isSandboxEnabled(d) && !!d.sandbox }) : []
    return c.json({ tools: defs.map((t) => ({ name: t.function.name, description: t.function.description ?? '' })) })
  })

  app.post('/api/v1/conversations/:id/tool-calls/:toolCallId/approve', async (c) => {
    const approval = await readApproval(c)
    if (approval instanceof Response) return approval
    const conv = d.db.getConversation(approval.convId)
    if (!conv) return conversationNotFound(c)
    const refused = standingApprovalRefusal(c, approval) ?? callerRefusal(c, d, conv, approval) ?? decisionRefusal(c, d, approval)
    if (refused) return refused
    const applied = applyDecision(d, approval)
    if (!resolveToolApproval(approval.callKey, applied)) {
      return chatError(c, 404, 'not_found', 'No pending approval for this tool call (it may have already timed out or been resolved).')
    }
    return c.json({ ok: true })
  })
}

async function readApproval(c: Context): Promise<Approval | Response> {
  const { id: convId, toolCallId } = c.req.param()
  const b = await readChatBody<{ toolName?: string; decision?: string }>(c)
  if (b instanceof Response) return b
  if (nonStringField(b, ['toolName'])) return chatError(c, 400, 'invalid_input', 'toolName must be a string.')
  const toolName = (b.toolName ?? '').trim()
  if (!toolName) return chatError(c, 400, 'invalid_input', 'toolName is required.')
  if (!DECISIONS.includes(b.decision as string)) return chatError(c, 400, 'invalid_input', 'decision must be one of: allow, deny, allow_chat, always_allow.')
  return { convId, callKey: `${convId}:${toolCallId}`, toolName, decision: b.decision as Decision }
}

/** Whether the body's tool name or the name the pending call was registered with (execute-with-approval.ts and
 *  code-session.ts record it) matches: the caller picks the body's, so the pending one decides as well. */
function namesTool(approval: Approval, matches: (name: string) => boolean): boolean {
  const pendingName = pendingToolApprovalName(approval.callKey)
  return matches(approval.toolName) || (pendingName !== undefined && matches(pendingName))
}

/** run_python asks before every run (ALWAYS_ASK_TOOLS): a standing approval for it would only be saved, never honored,
 *  and the client offers none. Refused rather than saved, by either name. */
function standingApprovalRefusal(c: Context, approval: Approval): Response | null {
  if (approval.decision !== 'allow_chat' && approval.decision !== 'always_allow') return null
  if (!namesTool(approval, (name) => ALWAYS_ASK_TOOLS.has(name))) return null
  return chatError(c, 400, 'invalid_input', 'This tool can only be allowed one call at a time.')
}

/** Letting a call run is a host-side action for a Code session's pending call (bash, edit, write: what opening Code
 *  needs), an MCP server tool (it runs with the owner's credentials) and run_python (the model's code on this
 *  machine): held to isLocalOrAuthenticated, as this route is behind lanAuth only. A deny runs nothing and stays open.
 *  api_key_required: the web client opens its key prompt on it. */
function callerRefusal(c: Context, d: Deps, conv: Conversation, approval: Approval): Response | null {
  if (approval.decision === 'deny' || isLocalOrAuthenticated(c, d)) return null
  if (conv.kind === 'code') return chatError(c, 403, 'api_key_required', CODE_APPROVAL_REFUSED_MESSAGE)
  if (namesTool(approval, isMcpToolName)) return chatError(c, 403, 'api_key_required', MCP_APPROVAL_REFUSED_MESSAGE)
  if (namesTool(approval, (name) => ALWAYS_ASK_TOOLS.has(name))) return chatError(c, 403, 'api_key_required', RUN_PYTHON_APPROVAL_REFUSED_MESSAGE)
  return null
}

/** The bar of what the decision saves. "Always allow" persists a global tool policy for every future chat: refused to
 *  a remote access token (models:use is its default and minimum scope; "Allow for this chat" gives it the same for
 *  its own session), and held to hostGate like toolPolicies on PATCH /api/v1/settings. "Allow for this chat" of a tool
 *  set to Deny in Settings would take effect the moment the owner relaxes that Deny, so it is held to the bar the MCP
 *  refusal uses. */
function decisionRefusal(c: Context, d: Deps, approval: Approval): Response | null {
  if (approval.decision === 'always_allow') {
    if (grantKind(resolveKey(c, d) ?? { grant: undefined }) === 'remote') {
      return chatError(c, 403, 'forbidden', 'A remote access token cannot change tool permissions for every future chat — use "Allow for this chat" instead.')
    }
    if (!hostGate(c, d)) {
      return chatError(c, 403, 'api_key_required', 'Allowing a tool for every future chat requires a valid API key — use "Allow for this chat" instead.')
    }
  }
  const denied = d.store.snapshot().tools.toolPolicies?.[approval.toolName] === 'deny'
  if (approval.decision === 'allow_chat' && denied && !isLocalOrAuthenticated(c, d)) return chatError(c, 403, 'api_key_required', DENIED_TOOL_CHAT_ALLOW_REFUSED)
  return null
}

/** Saves what the decision stands for and answers what the pending call gets. Before resolveToolApproval: a same-turn
 *  repeat tool call re-reads policies fresh on every iteration, so resolving first would let it see the stale policy
 *  and re-prompt for a tool just allowed. */
function applyDecision(d: Deps, approval: Approval): 'allow' | 'deny' {
  if (approval.decision === 'always_allow') {
    d.store.update((cfg) => {
      cfg.tools.toolPolicies = { ...(cfg.tools.toolPolicies ?? {}), [approval.toolName]: 'allow' }
    })
  } else if (approval.decision === 'allow_chat') {
    d.db.setToolOverride(approval.convId, approval.toolName, 'allow')
  }
  return approval.decision === 'deny' ? 'deny' : 'allow'
}
