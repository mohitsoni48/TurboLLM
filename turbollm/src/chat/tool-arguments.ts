// A tool call's argument text as the turn reads it (CHEF-C-020, CHEF-C-021, CHEF-C-102): empty text is no arguments,
// text that parses is passed on as it parsed (a JSON value that is not an object keeps today's handling), and any
// other text is answered with string:chef.tool.args_not_json, which the model reads and the reply shows.

/** value:chef.tool_args.excerpt_chars: the most characters of unparseable argument text quoted back. */
export const ARGUMENTS_EXCERPT_CHARS = 200

/** string:chef.tool.args_not_json. */
const ARGUMENTS_NOT_JSON = 'Error: the arguments of {tool} are not valid JSON ({detail}), so the call was not run. Arguments received: {excerpt}'

export type ToolArguments = { args: Record<string, unknown> } | { error: string }

export function readToolArguments(name: string, text: string): ToolArguments {
  if (text === '') return { args: {} }
  try {
    return { args: JSON.parse(text) as Record<string, unknown> }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return { error: argumentsNotJson(name, error.message, text) }
  }
}

function argumentsNotJson(name: string, detail: string, text: string): string {
  const fills: Record<string, string> = { tool: name, detail, excerpt: [...text].slice(0, ARGUMENTS_EXCERPT_CHARS).join('') }
  return ARGUMENTS_NOT_JSON.replace(/\{(tool|detail|excerpt)\}/g, (_, key: string) => fills[key])
}
