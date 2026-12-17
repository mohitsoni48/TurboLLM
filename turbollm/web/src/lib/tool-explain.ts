/** Tools that ask before every call, offered no standing approval (the daemon's tool-policy.ts ALWAYS_ASK_TOOLS). */
export const ALWAYS_ASK_TOOLS: ReadonlySet<string> = new Set(['run_python'])

/** The daemon's tool that reads a file from the chat's folder (GitHub #341). */
export const READ_FOLDER_FILE = 'read_folder_file'

/** Labels a tool's own name does not spell out when its underscores become spaces. */
const FRIENDLY_NAMES: Readonly<Record<string, string>> = { [READ_FOLDER_FILE]: 'Read folder file' }

/** Tools whose `code` argument is what runs: an approval shows all of it, never a summary of it. */
export const CODE_TOOLS: ReadonlySet<string> = new Set(['run_python', 'run_code'])

/** Strips an MCP tool's server-prefix (`mcp__server__tool` → `tool`) and turns
 *  underscores into spaces for display, e.g. in the approval bar and tool-call cards. */
export function friendlyName(name: string): string {
  const label = FRIENDLY_NAMES[name]
  if (label) return label
  if (name.startsWith('mcp__')) return name.replace(/^mcp__[^_]+(?:_[^_]+)*__/, '')
  return name.replace(/_/g, ' ')
}

/** PURE: mirrors resolveSearchQuery in src/tools/builtin.ts — the schema declares a single
 *  required `query: string`, but a model sometimes emits `queries: string[]` instead (seen from
 *  a small local model whose tool-calling drifted from the declared schema); fall back to the
 *  first entry rather than rendering the literal string "undefined" in the approval dialog. */
function resolveSearchQuery(args: Record<string, unknown>): string {
  if (typeof args.query === 'string') return args.query
  if (Array.isArray(args.queries) && typeof args.queries[0] === 'string') return args.queries[0]
  return ''
}

/** Short, one-line human-readable summary of what a tool call is about to run.
 *  Used in the approval bar (and optionally as a tool-call card tooltip). */
export function describeToolCall(name: string, args: Record<string, unknown>): string {
  if (name === 'web_search') return `Search the web for "${resolveSearchQuery(args)}"`
  if (name === 'fetch_url') return `Fetch ${String(args.url)}`
  if (name === 'run_code' || name === 'run_python') {
    // The code itself is shown whole below the summary (CODE_TOOLS): a part of it here would be a part of what runs.
    const lines = String(args.code ?? '').split('\n').length
    return `Run ${name === 'run_code' ? 'JavaScript' : 'Python in the sandbox'} (${lines} ${lines === 1 ? 'line' : 'lines'})`
  }
  if (name === READ_FOLDER_FILE) return describeFolderFileRead(args)
  if (name.startsWith('mcp__')) {
    const match = name.match(/^mcp__([^_]+(?:_[^_]+)*)__/)
    const server = match?.[1] ?? 'server'
    return `Call "${friendlyName(name)}" on ${server}`
  }
  return `Run "${name}"`
}

function describeFolderFileRead(args: Record<string, unknown>): string {
  const read = `Read "${String(args.name ?? '')}" from this chat's folder`
  return typeof args.offset === 'number' && args.offset > 1 ? `${read}, from line ${args.offset}` : read
}
