// The banner above the composer: why a run cannot start, or what it will not be able to do.
import { useNavigate } from 'react-router-dom'
import type { ComputerOverview, ComputerText } from '../../../../src/contract/computer'
import { ConfirmButton } from './ConfirmButton'
import { CLEAR_BROWSER_DATA, noticeText } from './labels'

function Action({ text, onClear }: { text: ComputerText; onClear: () => void }) {
  const navigate = useNavigate()
  if (text === 'no-model') {
    return <button type="button" className="ml-1 underline" onClick={() => navigate('/models')}>Open Models</button>
  }
  if (text !== 'browser-removed') return null
  return (
    <ConfirmButton type="button" variant="outline" size="sm" className="ml-2" data-testid="computer-clear-browser-data"
      question={CLEAR_BROWSER_DATA.question} detail={CLEAR_BROWSER_DATA.detail} confirmId={CLEAR_BROWSER_DATA.confirmId}
      onConfirm={onClear}>
      {CLEAR_BROWSER_DATA.confirmLabel}
    </ConfirmButton>
  )
}

export function Notices({ overview, onClear }: { overview: ComputerOverview | undefined; onClear: () => void }) {
  if (!overview?.texts.length) return null
  return (
    <div className="mb-2 rounded-md border border-[color:var(--warn)] bg-[color-mix(in_srgb,var(--warn)_8%,transparent)] px-3 py-2 text-[13px] text-ink">
      {overview.texts.map((text) => (
        <p key={text} data-testid={`computer-notice-${text}`}>
          {noticeText(text, overview.missingBrowser)}
          <Action text={text} onClear={onClear} />
        </p>
      ))}
    </div>
  )
}
