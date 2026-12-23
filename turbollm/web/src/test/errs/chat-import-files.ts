// The chat files of error-surfacing's checks.md (Harness: chat files), written at test time from their descriptions,
// and the console capture flow:errs-chat-import judges with errs_warn_lines (source browser_console).
import { vi } from 'vitest'
import { CHAT_MODEL } from '../mgch-chat-daemon'

export const FIXTURE_MESSAGE = 'errs fixture message'
export const ABSENT_MODEL = 'errs-absent-model'

function chatExport(model: string): string {
  return JSON.stringify({ format: 'turbollm-chat', version: 1, title: 'errs fixture chat', model, messages: [{ role: 'user', content: FIXTURE_MESSAGE }] })
}

export const chatFiles = {
  valid: () => new File([chatExport(ABSENT_MODEL)], 'errs-chat-valid.json', { type: 'application/json' }),
  present: () => new File([chatExport(CHAT_MODEL.key)], 'errs-chat-present.json', { type: 'application/json' }),
  broken: () => new File([chatExport(ABSENT_MODEL).slice(0, 60)], 'errs-chat-broken.json', { type: 'application/json' }),
  notChat: () => new File([JSON.stringify({ errs: 'not a chat export', items: [1, 2, 3] })], 'errs-not-chat.json', { type: 'application/json' }),
}

export interface ConsoleLine {
  level: 'warn' | 'error' | 'log' | 'info'
  text: string
}

/** Every console line the page writes, by level, plus the unhandled rejections, until `restore`. */
export function captureConsole(): { lines: ConsoleLine[]; rejections: unknown[]; restore(): void } {
  const lines: ConsoleLine[] = []
  const rejections: unknown[] = []
  for (const level of ['warn', 'error', 'log', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push({ level, text: args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(' ') })
    })
  }
  const onRejection = (reason: unknown) => rejections.push(reason)
  process.on('unhandledRejection', onRejection)
  const onWindowRejection = (event: PromiseRejectionEvent) => rejections.push(event.reason)
  window.addEventListener('unhandledrejection', onWindowRejection)
  return {
    lines,
    rejections,
    restore() {
      process.off('unhandledRejection', onRejection)
      window.removeEventListener('unhandledrejection', onWindowRejection)
    },
  }
}

/** errs_warn_lines for the browser console: the lines naming every one of `names`, exactly `count` at warning level and
 *  none at another level. */
export function judgeConsole(lines: readonly ConsoleLine[], names: readonly string[], count: number): string[] {
  const site = lines.filter((line) => names.every((name) => line.text.includes(name)))
  const warn = site.filter((line) => line.level === 'warn')
  const violations: string[] = []
  if (warn.length !== count) violations.push('count_mismatch')
  if (warn.length !== site.length) violations.push('wrong_channel')
  return violations
}
