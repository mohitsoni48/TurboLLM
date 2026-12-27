// The boundaries of the Computer service. The real adapters are agent-model.ts, browser-locator.ts and
// browser-launcher.ts; tests replace them.
import type { BrowserId } from '../contract/computer'
import type { Desktop } from './desktop'
import type { OwnAddressList } from './net-address'
import type { Choice } from './risk'
import type { Clock } from './timing'

export interface InstalledBrowser {
  id: BrowserId
  executable: string
}

export interface PrimaryModel {
  key: string
  name: string
  chat: boolean
  vision: boolean
}

export interface ToolCall {
  name: string
  /** JSON text, as OpenAI tool calls carry it. */
  arguments: string
}

export interface ModelReply {
  content: string
  toolCalls: ToolCall[]
}

export interface ModelInput {
  messages: unknown[]
  tools?: unknown[]
}

export interface AgentModel {
  primary(): PrimaryModel | null
  complete(input: ModelInput, signal: AbortSignal): Promise<ModelReply>
  /** Keeps the model loaded until the returned function is called. */
  hold(): () => void
  /** Called when the model is unloaded, replaced or its engine stops. Returns the unsubscribe. */
  onLost(listener: () => void): () => void
}

export interface PageElement {
  ref: string
  kind: 'button' | 'link' | 'field' | 'select'
  name: string
  accessibleName?: string
  field?: { type?: string; autocomplete?: string; label?: string }
  /** Set only when activating this element submits a form. */
  form?: { method: 'get' | 'post'; action?: string; searchRole?: boolean; singleSearchBox?: boolean; byEnterOnly?: boolean }
  /** Where a key press without a named element goes. */
  focused?: boolean
}

export interface PageObservation {
  url: string
  title: string
  text: string
  elements: PageElement[]
  dialog?: { kind: 'alert' | 'confirm' | 'prompt'; message: string }
}

export type PageAction =
  | { type: 'open'; url: string }
  | { type: 'back' }
  | { type: 'click'; ref: string }
  | { type: 'type'; ref: string; text: string }
  | { type: 'select'; ref: string; value: string }
  | { type: 'key'; key: string; ref?: string }
  | { type: 'scroll'; direction: string }
  | { type: 'wait' }
  | { type: 'dialog'; accept: boolean }

/** A control a click or key press would activate, with every name it has. */
export interface TargetControl {
  /** The browser's own number for the element. */
  id: number
  kind: PageElement['kind']
  names: string[]
  form?: PageElement['form']
}

/** An entry, radio button or checkbox the action would choose, with every name it has. */
export interface TargetChoice {
  id: number
  kind: Choice['kind']
  names: string[]
}

/** What an action would act on, as the browser itself reports it now. */
export interface ActionTarget {
  name: string
  controls: TargetControl[]
  choices?: TargetChoice[]
  /** The browser's own number for the element that takes the text, when there is one. */
  field?: number
  /** Text given to it is a secret. */
  sensitive: boolean
  /** What it would do cannot be told, so it is asked about. */
  unclassified: boolean
}

export interface ActResult {
  ok: boolean
  /** 'blocked' for a download or file picker, else what failed. */
  note?: string
}

/** A page load of the agent's tab, or of a frame inside it, held until the gate answers. */
export interface DocumentRequest {
  url: string
  method: string
  /** The address the tab shows now. */
  from: string
  /** The document is for a frame inside the page, not for the tab itself. */
  embedded?: boolean
  /** The user moved the tab, by the browser's own controls or a link they clicked. Unset means they did not. */
  byUser?: boolean
  /** The user has clicked or typed in a page since the agent last acted. */
  userActed?: boolean
  /** A fetch-only form that is not known to be a search is being sent. */
  sentForm?: boolean
}

export type NavigationGate = (request: DocumentRequest) => Promise<boolean>

export interface ControlledBrowser {
  observe(): Promise<PageObservation>
  act(action: PageAction): Promise<ActResult>
  /** What the action would act on, or null when its element is gone. `act` refuses it if that has changed. */
  inspect?(action: PageAction): Promise<ActionTarget | null>
  /** PNG bytes, sensitive fields covered. */
  screenshot(): Promise<Uint8Array>
  close(): Promise<void>
  /** The window was closed by someone else. */
  onClosed(listener: () => void): void
  /** Asked before the agent's tab loads a document; null stops asking. */
  guard?(gate: NavigationGate | null): void
}

export interface BrowserLocator {
  installed(): InstalledBrowser[] | Promise<InstalledBrowser[]>
}

export interface BrowserLauncher {
  launch(options: { browser: InstalledBrowser; profileDir: string }): Promise<ControlledBrowser>
}

export interface ComputerPorts {
  /** The config store: its directory is the data folder, daemon.experimental.computer the setting. */
  store: { dir(): string; snapshot(): { daemon: { experimental: { computer?: boolean } } } }
  model: AgentModel
  /** Whether this session has a desktop at all (a display on Linux). */
  desktopAvailable: () => boolean
  desktop: Desktop
  locator: BrowserLocator
  launcher: BrowserLauncher
  ownAddresses: () => OwnAddressList
  resolver: (host: string) => Promise<string[]>
  clock: Clock
}
