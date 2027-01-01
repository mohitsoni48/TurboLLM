// A generate call that never ran (MGCH-C-090, MGCH-C-091): its tool row names the tool and the prompt and reads why it
// did not run (its wait ran out, the user declined it, or the turn ended while it waited), with no done mark. Shown
// live from the turn's `not_run` frame and from the stored reply after a reload.
import type { NotRunReason } from '../../lib/chat-types'
import { friendlyName } from '../../lib/tool-explain'
import { useMgchText } from './mgch-strings'

const NOT_RUN_TEXT: Record<NotRunReason, string> = {
  expired: 'mgch.tool.not_run_expired',
  declined: 'mgch.tool.not_run_declined',
  stopped: 'mgch.tool.not_run_stopped',
}

export function GenerateCallRow({ tool, prompt, reason }: { tool: string; prompt: string; reason: NotRunReason }) {
  const t = useMgchText()
  return (
    <div data-testid="chat.tool_call" className="my-1.5 rounded-lg border border-border bg-panel-2 px-3 py-1.5">
      <div className="flex items-center gap-2">
        <span className="font-mono text-[12px] font-medium text-ink">{friendlyName(tool)}</span>
        <span data-testid="chat.tool_call.status" className="text-[11px] text-faint">{t(NOT_RUN_TEXT[reason])}</span>
      </div>
      {prompt && <p className="mt-0.5 text-[12px] text-muted">{prompt}</p>}
    </div>
  )
}

/** The prompt a generate call asked for. */
export function promptOf(args: Record<string, unknown>): string {
  return typeof args.prompt === 'string' ? args.prompt : ''
}
