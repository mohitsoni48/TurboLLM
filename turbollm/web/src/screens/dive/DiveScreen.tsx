import { type ReactNode, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ScreenHeader } from '../../components/common'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/sonner'
import { ApiError } from '../../lib/api'
import { type DiveMode, type DivePace, type DiveState, type DiveStep, useDive, useDiveActions, useDiveHistory, useDiveModel } from '../../lib/dive-queries'
import { useSettings } from '../../lib/queries'
import { useDocumentScroll } from '../../lib/scroll-mode'
import { shortcutFrom, shortcutShown, stepText } from './words'

const fail = (e: unknown) => { toast.error(e instanceof ApiError ? e.message : 'That did not work. Try again.') }

const MODES: Record<DiveMode, string> = { show_me: 'Show me', do_it: 'Do it' }
const PACES: Record<DivePace, string> = { deliberate: 'Slow', balanced: 'Normal', fast: 'Fast' }

function Card({ title, actions, children }: { title?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-panel p-4">
      {title && (
        <div className="mb-2 flex min-h-8 items-center justify-between gap-3">
          <h2 className="text-[14px] font-semibold text-ink">{title}</h2>
          {actions}
        </div>
      )}
      {children}
    </section>
  )
}

function Row({ title, text, children }: { title: string; text: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-border py-3 last:border-b-0 last:pb-0">
      <div className="min-w-0 flex-1 basis-64">
        <div className="text-[14px] font-medium text-ink">{title}</div>
        <div className="text-[12px] text-muted">{text}</div>
      </div>
      {children}
    </div>
  )
}

function Choice<T extends string>({ label, options, value, onChange }: { label: string; options: Record<T, string>; value: T; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-4">
      {(Object.keys(options) as T[]).map((key) => (
        <label key={key} className="flex cursor-pointer items-center gap-1.5 text-[13px] text-ink">
          <input type="radio" name={label} checked={value === key} onChange={() => onChange(key)} className="h-4 w-4 accent-[var(--accent)]" />
          {options[key]}
        </label>
      ))}
    </div>
  )
}

/** Waits for the next key combination after a click. Escape leaves it as it was. */
function ShortcutButton({ value, onChange }: { value: string; onChange: (keys: string) => void }) {
  const [waiting, setWaiting] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') return setWaiting(false)
      const keys = shortcutFrom(e)
      if (!keys) return
      setWaiting(false)
      if (keys !== value) onChange(keys)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [waiting, value, onChange])
  return (
    <Button size="sm" variant="outline" onClick={() => setWaiting(true)} onBlur={() => setWaiting(false)} aria-label={`Shortcut: ${shortcutShown(value)}. Change it`}>
      {waiting ? 'Press the new keys…' : shortcutShown(value)}
    </Button>
  )
}

function Off({ onTurnOn, busy }: { onTurnOn: () => void; busy: boolean }) {
  return (
    <Card>
      <div className="flex max-w-prose flex-col gap-3 text-[13px] text-ink">
        <p>
          Turbo Dive is a small bar that opens over any program when you press a shortcut. Drag it where you like, and pull its corner to resize it. Type or say what you want, such as “click Save”,
          “open YouTube” or “where do I change the font?”, and it shows you where to click. If you allow it, it clicks and types for you.
        </p>
        <ul className="list-disc space-y-1 pl-5 text-muted">
          <li>It uses the model you have loaded in TurboLLM. Simple commands work without one.</li>
          <li>It looks at the window you are in only when you ask for something. Pictures of your screen are never saved.</li>
          <li>It asks before it deletes, sends, pays or installs, and before it presses Enter or clicks something it does not know. Move your mouse and it pauses. Press Esc twice and it stops.</li>
        </ul>
        <div><Button disabled={busy} onClick={onTurnOn}>Turn on Turbo Dive</Button></div>
      </div>
    </Card>
  )
}

function Status({ dive, onTurnOff, busy }: { dive: DiveState; onTurnOff: () => void; busy: boolean }) {
  const { ask, start } = useDiveActions()
  const model = useDiveModel(true)
  const shortcut = dive.settings?.shortcut
  // It has settings to show once it has said its first word.
  const ready = dive.running && dive.settings !== null
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-72 text-[13px]">
          {shortcut && !dive.shortcutProblem && (
            <p className="text-[15px] font-medium text-ink">Press <kbd className="whitespace-nowrap rounded border border-border-strong bg-bg px-1.5 py-0.5 text-[13px]">{shortcutShown(shortcut)}</kbd> in any program.</p>
          )}
          {!ready && !dive.problem && <p className="text-[15px] font-medium text-ink">Starting…</p>}
          {dive.shortcutProblem && <p role="alert" className="text-err">{dive.shortcutProblem}</p>}
          {dive.problem && <p role="alert" className="text-err">{dive.problem}</p>}
          {model.data !== undefined && (
            <p className="mt-1.5 text-muted">
              {model.data ? `It uses ${model.data.name}, which is loaded now.` : 'No model is loaded, so only simple commands work, such as “click Save”.'}
              {model.data && !model.data.sees && ' This model cannot look at pictures, so it finds only controls that have a name.'}
              {!model.data && <> <Link to="/models" className="text-accent underline underline-offset-2">Load a model</Link></>}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {ready && dive.working && <Button variant="outline" onClick={() => ask.mutate({ do: 'stop' }, { onError: fail })}>Stop the task</Button>}
          {ready && <Button onClick={() => ask.mutate({ do: 'open' }, { onError: fail })}>Open the bar</Button>}
          {!dive.running && dive.problem && <Button disabled={start.isPending} onClick={() => start.mutate(undefined, { onError: fail })}>Start again</Button>}
          <Button variant="outline" disabled={busy} onClick={onTurnOff}>Turn off</Button>
        </div>
      </div>
    </Card>
  )
}

function DiveSettings({ settings }: { settings: NonNullable<DiveState['settings']> }) {
  const { ask } = useDiveActions()
  return (
    <Card title="Settings">
      <Row title="What it does" text={settings.do_it_agreed ? '“Show me” marks where to click. “Do it” clicks and types for you.' : '“Show me” marks where to click. “Do it” clicks and types for you; a window opens first that asks if you allow this.'}>
        <Choice label="What it does" options={MODES} value={settings.mode} onChange={(mode) => ask.mutate({ do: 'mode', mode }, { onError: fail })} />
      </Row>
      <Row title="Speed" text="How long each step stays on the screen before it is done, so that you can stop it.">
        <Choice label="Speed" options={PACES} value={settings.pace} onChange={(pace) => ask.mutate({ do: 'pace', pace }, { onError: fail })} />
      </Row>
      <Row title="Shortcut" text="Opens the bar from any program. Use Ctrl, Alt or the Windows key with another key.">
        <ShortcutButton value={settings.shortcut} onChange={(keys) => ask.mutate({ do: 'shortcut', keys }, { onError: fail })} />
      </Row>
      <Row title="Speaking" text="Press the microphone in the bar and say it. TurboLLM's own voice model writes it down on this computer.">
        <Link to="/settings?section=voice" className="text-[13px] text-accent underline underline-offset-2">Voice settings</Link>
      </Row>
    </Card>
  )
}

function History({ steps }: { steps: DiveStep[] }) {
  const { clearHistory } = useDiveActions()
  return (
    <Card title="History" actions={steps.length > 0 && <Button size="sm" variant="outline" disabled={clearHistory.isPending} onClick={() => clearHistory.mutate(undefined, { onError: fail })}>Clear</Button>}>
      <p className="text-[12px] text-muted">What it did on this computer. What you typed is never written down.</p>
      {steps.length === 0 ? <p className="mt-3 text-[13px] text-muted">Nothing yet.</p> : (
        <ol className="mt-2">
          {steps.map((s, i) => (
            <li key={`${s.at}-${i}`} className="grid grid-cols-[8.5rem_1fr] gap-x-4 border-t border-border py-2 text-[13px]">
              <time dateTime={new Date(s.at * 1000).toISOString()} className="tabular-nums text-muted">
                {new Date(s.at * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              </time>
              <div className="min-w-0">
                <div className="break-words text-ink">{stepText(s)}</div>
                <div className="break-words text-[12px] text-muted">{s.window || 'a window without a name'}: {s.result}</div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </Card>
  )
}

/** Turbo Dive: its switch, its few settings and what it did. The bar itself is a program of its own (turbollm/dive),
 *  because a page cannot appear over other programs. */
export function DiveScreen() {
  useDocumentScroll()
  const dive = useDive()
  const history = useDiveHistory(dive.data?.enabled === true)
  const { save } = useSettings()
  const turn = (on: boolean) => save.mutate({ experimental: { dive: on } }, { onError: fail, onSuccess: () => void dive.refetch() })

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6 md:px-6">
      <ScreenHeader title="Turbo Dive" description="Type or say what should happen in any program on this computer." />
      {dive.isError && <Card><p className="text-[13px] text-muted">{dive.error instanceof ApiError ? dive.error.message : 'Turbo Dive cannot be used here.'}</p></Card>}
      {dive.data && !dive.data.enabled && <Off busy={save.isPending} onTurnOn={() => turn(true)} />}
      {dive.data?.enabled && (
        <>
          <Status dive={dive.data} busy={save.isPending} onTurnOff={() => turn(false)} />
          {dive.data.settings && <DiveSettings settings={dive.data.settings} />}
          {history.data && <History steps={history.data} />}
        </>
      )}
    </div>
  )
}
