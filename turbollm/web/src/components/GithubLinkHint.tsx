import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { track } from '../lib/api'
import { useTokenUsage } from '../lib/queries'

const REPO_URL = 'https://github.com/mohitsoni48/TurboLLM'
const SHOWN_KEY = 'tllm.githubLink.shown'
const MIN_CHAT_DAYS = 3

/** One line in an empty chat pointing at the repo, for someone who has chatted on three different days. It appears once
 *  per browser: showing it is what marks it as shown, so closing, clicking or ignoring it all end it. */
export function GithubLinkHint() {
  const [shownBefore] = useState(wasShown)
  const [closed, setClosed] = useState(false)
  const usage = useTokenUsage('all', !shownBefore).data
  const visible = !shownBefore && !closed && (usage?.activeDays ?? 0) >= MIN_CHAT_DAYS

  useEffect(() => { if (visible) markShown() }, [visible])

  if (!visible) return null
  return (
    <p className="flex items-center gap-1.5 text-[12px] text-faint">
      <span>
        Enjoying TurboLLM? It's{' '}
        <a
          href={REPO_URL}
          target="_blank"
          rel="noreferrer"
          onClick={() => { track('chat', 'open_github_link'); setClosed(true) }}
          className="text-muted underline hover:text-ink"
        >
          on GitHub
        </a>
        .
      </span>
      <button
        type="button"
        aria-label="Close"
        onClick={() => { track('chat', 'dismiss_github_link'); setClosed(true) }}
        className="shrink-0 hover:text-ink"
      >
        <X size={12} />
      </button>
    </p>
  )
}

/** With storage unavailable the line could not be limited to once, so it counts as already shown. */
function wasShown(): boolean {
  try { return localStorage.getItem(SHOWN_KEY) !== null } catch { return true }
}

function markShown(): void {
  try { localStorage.setItem(SHOWN_KEY, '1') } catch { /* quota / disabled storage */ }
}
