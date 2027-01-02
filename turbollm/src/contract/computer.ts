// The Computer API as both the daemon and the web app read it (/api/v1/computer).

export type BrowserId = 'chrome' | 'edge' | 'chromium'

export type ComputerText = 'no-model' | 'no-vision' | 'no-browser' | 'browser-removed' | 'no-desktop'

export type RunTarget = 'browser' | 'screen'

export type RunState =
  | 'running' | 'waiting_approval' | 'waiting_user' | 'finished' | 'failed' | 'stopped' | 'interrupted'

export type RunEndReason =
  | 'no-action' | 'step-limit' | 'time-limit' | 'reply-limit' | 'model-lost' | 'browser-failed' | 'save-failed'
  | 'screen-failed'

export type RiskSignal =
  | 'name' | 'form' | 'unnamed-button' | 'sensitive-field' | 'confirm-dialog' | 'model-marked' | 'local-address'
  | 'unclassified'

/** The tools the model can call. The daemon describes each to it, and the app names each in words. */
export type ToolName =
  | 'open_url' | 'go_back' | 'click' | 'type' | 'select' | 'press_key' | 'scroll' | 'wait' | 'answer_dialog'
  | 'ask_user' | 'finish'
  | 'screen_click' | 'screen_double_click' | 'screen_type' | 'screen_key' | 'screen_scroll'

export interface RunStep {
  n: number
  /** The tool the model called. */
  action: string
  target: string
  /** 'done', 'denied', 'blocked', 'missing', 'changed', 'answered', or what failed. */
  result: string
  reason: string
  decision?: 'allow' | 'deny'
  /** File name under the run's pictures. */
  picture?: string
  /** What the user typed in reply to a question. */
  answer?: string
}

export interface PendingRequest {
  id: string
  kind: 'approval' | 'question' | 'continue'
  site?: string
  target?: string
  risks?: RiskSignal[]
  text?: string
  sensitive?: boolean
  question?: string
  picture?: string
}

export interface RunSummary {
  id: string
  task: string
  model: string
  state: RunState
  startedAt: number
  endedAt: number | null
}

export interface Run extends RunSummary {
  /** What the run worked in. A run saved before the screen existed has none, and was in the browser. */
  target?: RunTarget
  reason: RunEndReason | null
  answer: string | null
  steps: RunStep[]
  pending: PendingRequest | null
}

export interface ComputerOverview {
  offered: boolean
  startAvailable: boolean
  texts: ComputerText[]
  browser: { id: BrowserId } | null
  missingBrowser?: BrowserId
  /** Whether a task can run on this machine's own screen. */
  screenAvailable?: boolean
  /** Why the screen cannot be controlled here, when it cannot. */
  screenNote?: string
  activeRun: Run | null
}
