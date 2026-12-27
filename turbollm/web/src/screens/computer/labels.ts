import type { BrowserId, ComputerText, RiskSignal, RunEndReason, RunState, ToolName } from '../../../../src/contract/computer'

export const BROWSER_NAMES: Record<BrowserId, string> = { chrome: 'Google Chrome', edge: 'Microsoft Edge', chromium: 'Chromium' }

export const LIMITS_TEXT = 'Approvals catch common risky actions, not all of them. Watch the run.'

export function noticeText(text: ComputerText, missing: BrowserId | undefined): string {
  switch (text) {
    case 'no-model': return 'Load a model on this computer first.'
    case 'no-vision': return 'This model cannot see images. It will work from the page\'s text, which may miss things.'
    case 'no-browser': return 'Install Google Chrome, Microsoft Edge or Chromium to use Computer.'
    case 'browser-removed':
      return `The browser that holds your Computer sign-ins, ${missing ? BROWSER_NAMES[missing] : 'the one used before'}, is not installed. Reinstall it, or clear browser data to use another browser.`
    case 'no-desktop': return 'A desktop session is needed to use Computer.'
  }
}

export const STATE_NAMES: Record<RunState, string> = {
  running: 'Running', waiting_approval: 'Waiting for approval', waiting_user: 'Waiting for you', finished: 'Finished',
  failed: 'Failed', stopped: 'Stopped', interrupted: 'Interrupted',
}

export const isActive = (state: RunState): boolean =>
  state === 'running' || state === 'waiting_approval' || state === 'waiting_user'

export const day = (at: number): string =>
  new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

export const CLEAR_BROWSER_DATA = {
  question: 'Clear browser data?',
  detail: 'Sign-ins and everything else the Computer browser saved are removed.',
  confirmId: 'computer-clear-confirm',
  confirmLabel: 'Clear browser data',
}

export const NO_ANSWER_TEXT = 'The agent finished without an answer.'
export const INTERRUPTED_TEXT = 'TurboLLM closed during this run. Nothing more was done.'
export const RUN_ENDED_TEXT =
  'This run has ended. A new task starts fresh: the agent does not remember this one. The browser stays as you left it.'
export const RUN_AGAIN_TEXT = 'Run again: put this task back in the box'
export const BUSY_TEXT = 'A task is already running.'
export const EMPTY_TEXT = 'A model on this computer does your task in its own browser window. It asks you before risky actions.'

export const REASON_TEXTS: Record<RunEndReason, string> = {
  'no-action': 'This model did not give usable actions. Try a model that supports tool calls.',
  'step-limit': 'The run reached its limit of steps.',
  'time-limit': 'The run reached its time limit.',
  'reply-limit': 'A reply from the model took too long.',
  'model-lost': 'The model stopped or was unloaded.',
  'browser-failed': 'The browser failed.',
  'save-failed': 'The run could not be saved.',
  'screen-failed': 'The screen could not be controlled.',
}

export const RISK_NAMES: Record<RiskSignal, string> = {
  name: 'The name suggests something hard to undo',
  form: 'Sends a form',
  'unnamed-button': 'A button with no name',
  'sensitive-field': 'A sensitive field',
  'confirm-dialog': 'Confirms a dialog',
  'model-marked': 'The model marked it as risky',
  'local-address': 'An address on this computer or network',
  unclassified: 'TurboLLM cannot tell what this would do',
}

const ACTION_NAMES: Record<ToolName, string> = {
  open_url: 'Open page', go_back: 'Go back', click: 'Click', type: 'Type', select: 'Choose',
  press_key: 'Press key', scroll: 'Scroll', wait: 'Wait', answer_dialog: 'Answer dialog', ask_user: 'Ask you', finish: 'Finish',
  screen_click: 'Click the screen', screen_double_click: 'Double-click the screen', screen_type: 'Type on the screen',
  screen_key: 'Press a key on the screen', screen_scroll: 'Scroll the screen',
}

/** A saved step can carry a name this version no longer knows: it is shown as it is. */
export const actionName = (tool: string): string => ACTION_NAMES[tool as ToolName] ?? tool
