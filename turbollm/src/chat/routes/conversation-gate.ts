// The gate on every route under a conversation id (route-modules RTMD-C-001.2 to RTMD-C-001.4).
//
// A Code session's conversation (kind 'code') is Code's own: its transcript holds the session's bash output and file
// contents, and pi replays it into the model on the next turn. So every route that reads or changes one by id is held
// to codeAuth's bar (codeGateBlocks), as /api/v1/code/* is: these routes are behind lanAuth only, so a keyless Serve
// identity, Access JWT or open-LAN peer, or a remote token, that codeAuth refuses could otherwise read, export,
// rewrite and delete a Code transcript once it had the id. One gate for every route under the id, so a new one is
// covered too. Not the tool-call approve route: a Deny there must stay open to anyone, so what it lets a caller decide
// on a Code conversation is gated by decision in that route. api_key_required: the web client opens its key prompt.
//
// A chat routine's run conversation (kind 'agent') is the routine's own in the same way: an approved stalled run
// resumes from its persisted messages and then runs every tool the agent lists, unattended. So for a routine whose
// agent lists an MCP server tool, every route that changes the conversation is held to the bar the routine routes hold
// its prompt, run-now and approve to (codeGateBlocks). Reads stay open, as the run's result does on the routine routes.
import type { MiddlewareHandler } from 'hono'
import type { Deps } from '../../deps'
import { codeGateBlocks } from '../../routines/routine-routes'
import { listsMcpTool } from '../../tools/tool-registry'
import { chatError } from './chat-route-support'

const CODE_CONVERSATION_REFUSED = 'A valid API key is required to access Code from a non-host device.'
const MCP_ROUTINE_CONVERSATION_REFUSED = 'Changing the conversation of a routine whose agent uses an MCP server tool requires a valid API key from a non-host device.'
const APPROVE_ROUTE = /^\/api\/v1\/conversations\/[^/]+\/tool-calls\/[^/]+\/approve$/

export function conversationGate(d: Deps): MiddlewareHandler {
  return async (c, next) => {
    if (APPROVE_ROUTE.test(c.req.path)) return next()
    const id = c.req.param('id')
    const conv = id ? d.db.getConversation(id) : null
    if (conv?.kind === 'code' && codeGateBlocks(c, d)) return chatError(c, 403, 'api_key_required', CODE_CONVERSATION_REFUSED)
    const read = c.req.method === 'GET' || c.req.method === 'HEAD'
    if (!read && conv?.kind === 'agent' && runsMcpAgent(d, conv.agentId) && codeGateBlocks(c, d)) {
      return chatError(c, 403, 'api_key_required', MCP_ROUTINE_CONVERSATION_REFUSED)
    }
    return next()
  }
}

/** Does the chat agent a routine run's conversation belongs to list an MCP server tool now? Read live, as the
 *  routine runner and the routine routes read it. */
function runsMcpAgent(d: Deps, agentId: string | undefined): boolean {
  const agent = agentId ? d.store.snapshot().customAgents?.find((a) => a.id === agentId) : undefined
  return !!agent && listsMcpTool(agent.tools)
}
