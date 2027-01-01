// What an import shows on the chat screen (MGGL-C-042, MGGL-C-053, MGGL-C-060.6, MGGL-W-003.2): the upload percent while
// the file is sent, a line saying why a file was refused or what it left out, and on a forwarding device the refusal
// dialog whose message is its description, with Import without media, Try again, Cancel and, with no link chosen,
// the link settings.
import { useNavigate } from 'react-router-dom'
import { SETTINGS_PATH } from '../../chat/setup-card'
import { browserLocale, formatCount } from '../../mgen-strings'
import { ModalShell } from '../../workflows/ModalShell'
import { useMgglText } from '../mggl-strings'
import type { ChatImport } from './useChatImport'

export function ChatImportFeedback({ chatImport }: { chatImport: ChatImport }) {
  const t = useMgglText()
  const { state } = chatImport
  const line = 'px-4 py-1.5 text-[12px] text-muted'
  return (
    <>
      {state.phase === 'sending' && (
        <p data-testid="mggl.import.progress" className={line}>
          {t('mgch.card.percent', { percent: formatCount(state.percent, browserLocale()) })}
        </p>
      )}
      {state.phase === 'said' && (
        <p data-testid="mggl.import.result" role="status" className={line}>
          {state.text}
        </p>
      )}
      {state.phase === 'refused' && <ImportRefusalDialog chatImport={chatImport} message={state.message} linkSettings={state.kind === 'forward_not_configured'} />}
    </>
  )
}

function ImportRefusalDialog({ chatImport, message, linkSettings }: { chatImport: ChatImport; message: string; linkSettings: boolean }) {
  const t = useMgglText()
  const navigate = useNavigate()
  const button = 'rounded-md border border-border px-3 py-1.5 text-[13px] font-medium text-ink hover:bg-panel-2'
  return (
    <ModalShell testId="mggl.import.dialog" title={message} titleTestId="mggl.import.message" describedByTitle onClose={chatImport.dismiss}>
      <div className="mt-2 flex flex-wrap justify-end gap-2">
        {linkSettings && (
          <button
            type="button"
            data-testid="mggl.import.open_link_settings"
            className={button}
            onClick={() => {
              chatImport.dismiss()
              return navigate(SETTINGS_PATH.open_link_settings)
            }}
          >
            {t('mgen.setup.open_link_settings')}
          </button>
        )}
        <button type="button" data-testid="mggl.import.without_media" className={button} onClick={() => chatImport.sendAgain(true)}>
          {t('mggl.import.without_media')}
        </button>
        <button type="button" data-testid="mggl.import.retry" className={button} onClick={() => chatImport.sendAgain(false)}>
          {t('mggl.import.retry')}
        </button>
        <button type="button" data-testid="mggl.import.cancel" className={button} onClick={chatImport.dismiss}>
          {t('mggl.import.cancel')}
        </button>
      </div>
    </ModalShell>
  )
}
