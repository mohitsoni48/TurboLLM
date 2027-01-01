// The Workspace mode control, shared by the Workspace sidebar and the text classification playground's own left
// column so the two cannot drift. Chat | Code | Routines | Media (the gallery of generated images and videos,
// media-generation/gallery MGGL-W-001.6 to .9) share one row of equal segments; whenever the user has a text
// classification model, "Text classification" is a full-width second row of the same bordered control (ADR-444,
// amended 2026-09-25). While a Jev model has taken the Workspace over (ADR-434 (i)(1)), Chat, Code, Routines and
// Media are unreachable, so only that row is left. When a label does not fit its share, every segment of the row shows
// its icon only (mode-row-layout.ts).
import { AlarmClock, FlaskConical, Images, MessageSquare, SquareTerminal, type LucideIcon } from 'lucide-react'
import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { track } from '../lib/api'
import { TEXT_CLASSIFICATION_PATH, hasTextClassifier, jevPresence, modelsOnceScanned } from '../lib/jev-mode'
import { useCodeFeatureEnabled } from '../lib/platform'
import { useMgglText } from '../media/gallery/mggl-strings'
import { useModels, useSettings, useStatus } from '../lib/queries'
import { loadedSystemOneModel } from '../lib/systemone-model'
import type { ModelEntry, Status } from '../lib/types'
import { cn, readLastChatConvId, readLastCodeSessionId } from '../lib/utils'
import { MEDIA_PATH, type WorkspaceMode, workspaceModeOf } from '../lib/workspace-mode'
import { MEDIA_MODE, modeRowLayout, TEXT_CLASSIFICATION_MODE, type TextClassificationState } from './mode-row-layout'
import { SEGMENT_CLASS, useModeRowFit } from './use-mode-row-fit'

type ModeTab = { mode: WorkspaceMode; href: string; label: string; icon: LucideIcon; testId?: string; onOpen?: () => void }

interface ModeChoices {
  work: ModeTab[]
  media: ModeTab
  textClassification: ModeTab
  textClassificationState: TextClassificationState
}

export function WorkspaceModeTabs({ collapsed = false }: { collapsed?: boolean }) {
  const choices = useModeChoices()
  const active = workspaceModeOf(useLocation().pathname)
  const [control, setControl] = useState<HTMLDivElement | null>(null)
  const fit = useModeRowFit(control)
  // The collapsed rail keeps its Chat | Code | Routines | Text classification icons: Media is specified for the expanded
  // control only (MGGL-W-001.4), and the rail's own test pins its icons (gallery SPEC-FEEDBACK SF-39).
  if (collapsed) return <RailIcons tabs={railTabs(choices)} active={active} />
  const rows = modeRowLayout({
    innerWidth: fit.innerWidth,
    segments: choices.work.map((tab) => tab.mode),
    textClassification: choices.textClassificationState,
    labelNeeds: fit.labelNeeds,
  })
  return (
    <div ref={setControl} className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border" role="group" aria-label="Workspace mode" data-testid="workspace.mode.control">
      {rows.map((segments) => (
        <SegmentRow
          key={segments[0].mode}
          tabs={segments.map((segment) => tabOf(choices, segment.mode))}
          labelShown={!fit.measured || segments.every((segment) => segment.labelShown)}
          active={active}
        />
      ))}
    </div>
  )
}

/** The tab a laid-out segment stands for (the layout names text classification `text_classification`). */
function tabOf(choices: ModeChoices, mode: string): ModeTab {
  if (mode === MEDIA_MODE) return choices.media
  if (mode === TEXT_CLASSIFICATION_MODE) return choices.textClassification
  const tab = choices.work.find((work) => work.mode === mode)
  if (!tab) throw new Error(`no workspace mode ${mode}`)
  return tab
}

/** The rail's icons: the work modes, then text classification when the user has such a model, alone in a takeover. */
function railTabs(choices: ModeChoices): ModeTab[] {
  if (choices.textClassificationState === 'takeover') return [choices.textClassification]
  return choices.textClassificationState === 'present' ? [...choices.work, choices.textClassification] : choices.work
}

function useModeChoices(): ModeChoices {
  const status = useStatus().data
  const models = modelsOnceScanned(useModels().data)
  const work = useWorkTabs()
  const textClassification = textClassificationTabFor(status, models)
  const media = mediaTab(useMgglText()('mggl.title'))
  return { work, media, textClassification, textClassificationState: textClassificationStateOf(status, models) }
}

function textClassificationStateOf(status: Status | undefined, models: ModelEntry[] | undefined): TextClassificationState {
  if (jevPresence(status, models) === 'loaded') return 'takeover'
  return hasTextClassifier(status, models) ? 'present' : 'none'
}

/** Switching modes returns to the conversation or session last open in that mode, not to its root. */
function useWorkTabs(): ModeTab[] {
  // Experimental and off by default (Settings → Experimental): the tab is omitted, not disabled, and App.tsx's own
  // route gate stops a stale link or typed URL from reaching Routines anyway.
  const routinesEnabled = useSettings().query.data?.experimental?.routines ?? false
  // Code is cut from the Android release (platform.ts). `=== true` is load-bearing: the hook's third state is
  // "sysinfo hasn't answered yet", and rendering the tab through it would flash Code onto the Android app.
  const codeEnabled = useCodeFeatureEnabled() === true
  return [
    { mode: 'chat', href: lastPathIn('/workspace/chat', readLastChatConvId()), label: 'Chat', icon: MessageSquare, testId: 'workspace.mode.chat' },
    ...(codeEnabled ? [codeTab()] : []),
    ...(routinesEnabled ? [routinesTab()] : []),
  ]
}

function codeTab(): ModeTab {
  return { mode: 'code', href: lastPathIn('/workspace/code', readLastCodeSessionId()), label: 'Code', icon: SquareTerminal, testId: 'workspace.mode.code' }
}

function routinesTab(): ModeTab {
  return { mode: 'routines', href: '/workspace/routines', label: 'Routines', icon: AlarmClock }
}

/** The gallery's name is the text of its string key (MGGL-C-061). */
function mediaTab(label: string): ModeTab {
  return { mode: 'media', href: MEDIA_PATH, label, icon: Images, testId: 'mggl.nav.entry' }
}

function lastPathIn(section: string, lastOpenId: string | null): string {
  return lastOpenId ? `${section}/${lastOpenId}` : section
}

/** Opening the playground for a loaded Laya model keeps the event the old sidebar link recorded (ADR-444: telemetry
 *  names are kept). */
function textClassificationTabFor(status: Status | undefined, models: ModelEntry[] | undefined): ModeTab {
  const onOpen = layaIsLoaded(status, models) ? () => track('workspace', 'open_laya_playground') : undefined
  return { mode: 'text-classification', href: TEXT_CLASSIFICATION_PATH, label: 'Text classification', icon: FlaskConical, testId: 'workspace.mode.text_classification', onOpen }
}

function layaIsLoaded(status: Status | undefined, models: ModelEntry[] | undefined): boolean {
  return loadedSystemOneModel(status, models)?.checkpoints !== undefined
}

/** One row of equal segments (MGGL-W-001.7); when a label does not fit its share, every segment of the row shows its
 *  icon only, named by its label (MGGL-W-001.8). */
function SegmentRow({ tabs, labelShown, active }: { tabs: ModeTab[]; labelShown: boolean; active: WorkspaceMode }) {
  return (
    <div data-testid="workspace.mode.row" className="flex">
      {tabs.map(({ mode, href, label, icon: Icon, testId, onOpen }) => {
        const named = labelShown ? {} : { 'aria-label': label, title: label }
        const content = (
          <>
            <Icon size={13} aria-hidden className="shrink-0" />
            <span data-mode-label={mode} className={labelShown ? 'whitespace-nowrap' : 'sr-only'}>
              {label}
            </span>
          </>
        )
        return mode === active ? (
          <span key={mode} data-testid={testId} aria-current="page" {...named} className={SEGMENT_CLASS} style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}>
            {content}
          </span>
        ) : (
          <Link key={mode} data-testid={testId} to={href} onClick={onOpen} {...named} className={cn(SEGMENT_CLASS, 'text-muted transition-colors hover:bg-panel hover:text-ink')}>
            {content}
          </Link>
        )
      })}
    </div>
  )
}

/** The collapsed rail's icon form — the same active treatment as the app's own NavRail (Shell.tsx). */
function RailIcons({ tabs, active }: { tabs: ModeTab[]; active: WorkspaceMode }) {
  return (
    <>
      {tabs.map(({ mode, href, label, icon: Icon, onOpen }) => (
        <Link
          key={mode}
          to={href}
          title={label}
          onClick={onOpen}
          aria-current={mode === active ? 'page' : undefined}
          className={cn(
            'grid h-7 w-7 place-items-center rounded-md transition-colors',
            mode === active ? 'bg-accent/12 text-accent' : 'text-muted hover:bg-panel hover:text-ink',
          )}
        >
          <Icon size={15} />
        </Link>
      ))}
    </>
  )
}
