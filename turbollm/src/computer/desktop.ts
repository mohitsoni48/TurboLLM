// The screen the agent can control, as a port: a run, its approval rules and its step record are the same as the
// browser's, and a test can drive them without a real screen.
export interface DesktopWindow {
  /** The desktop's own number for the window. */
  id: string
  /** The window's title. Read from the machine, so it is data the model is shown, never an instruction. */
  title: string
  /** The program's own name, as the desktop reports it. */
  app: string
}

export interface DesktopObservation {
  screen: { width: number; height: number }
  pointer: { x: number; y: number }
  /** The window the user works in, or the one under the pointer. Null when neither can be read. */
  window: DesktopWindow | null
}

export type DesktopAction =
  | { type: 'click'; x: number; y: number; button: 'left' | 'right' }
  | { type: 'double_click'; x: number; y: number }
  | { type: 'type'; text: string }
  | { type: 'key'; key: string }
  | { type: 'scroll'; direction: 'up' | 'down'; amount: number }

export interface DesktopResult {
  ok: boolean
  /** Why it did not work, for the step's result. Never quotes the screen. */
  note?: string
}

export interface Desktop {
  /** Why this machine's screen cannot be controlled, or null when it can. */
  unsupported(): string | null
  observe(): Promise<DesktopObservation>
  act(action: DesktopAction): Promise<DesktopResult>
  /** PNG of the whole screen. */
  screenshot(): Promise<Uint8Array>
  /** Registers the system-wide stop hotkey, which ends the run from any app. */
  watchStop(onPress: () => void): Promise<'registered' | 'unsupported'>
  /** Stops watching the hotkey. Called when the run ends. */
  release(): void
}
