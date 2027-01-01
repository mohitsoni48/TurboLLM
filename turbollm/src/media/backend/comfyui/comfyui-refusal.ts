// Reading ComfyUI's answers to a call (CHEF-C-061, CHEF-C-063, CHEF-C-106): the prompt ID of an accepted prompt, and
// the error type and node IDs of a refusal. Nothing else is read from a refusal: its messages and details can quote the
// request's values (a prompt's text), which a job's reason never holds.

export interface RefusalFacts {
  errorType: string | null
  nodeIds: string[]
}

/** The prompt ID of `/prompt`'s answer, or null when it has none. */
export function readPromptId(answer: unknown): string | null {
  if (!isRecord(answer)) return null
  const id = answer.prompt_id
  return typeof id === 'string' && id !== '' ? id : null
}

/** The error type and node IDs a refusal body names (`{ error: { type }, node_errors: { <id>: ... } }`). */
export function readRefusal(body: unknown): RefusalFacts {
  if (!isRecord(body)) return { errorType: null, nodeIds: [] }
  const error = body.error
  const type = isRecord(error) ? error.type : null
  const nodes = body.node_errors
  return { errorType: typeof type === 'string' && type !== '' ? type : null, nodeIds: isRecord(nodes) ? Object.keys(nodes) : [] }
}

/** The body text as JSON, or null when it is not JSON (a refusal's body is read only for its facts). */
export function parsedBody(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

/** A refusal's message: what was refused, the status, and the facts above; never a request value. */
export function refusalMessage(call: string, status: number, facts: RefusalFacts): string {
  const type = facts.errorType ? `: ${facts.errorType}` : ''
  const nodes = facts.nodeIds.length > 0 ? ` (node${facts.nodeIds.length === 1 ? '' : 's'} ${facts.nodeIds.join(', ')})` : ''
  return `ComfyUI refused the ${call} (${status})${type}${nodes}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
