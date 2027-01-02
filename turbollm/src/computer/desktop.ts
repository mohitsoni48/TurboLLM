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
  /** Nothing was sent: the input would have reached another window than the expected one. */
  changed?: boolean
  /** Why it did not work, for the step's result. Never quotes the screen. */
  note?: string
}

export interface Desktop {
  /** Why this machine's screen cannot be controlled, or null when it can. */
  unsupported(): string | null
  observe(): Promise<DesktopObservation>
  /** The top-level window an input at that point of the picture would reach. X11 moves the pointer there to tell. */
  windowAt(x: number, y: number): Promise<DesktopWindow | null>
  /** Sends the input only while the window it would reach is still `expected`: the one at the point for a click, the
   *  one under the pointer for the wheel, the focused one for the keyboard. Otherwise answers `changed`. */
  act(action: DesktopAction, expected: DesktopWindow | null): Promise<DesktopResult>
  /** PNG of the whole screen. */
  screenshot(): Promise<Uint8Array>
  /** Registers the system-wide stop hotkey, which ends the run from any app. */
  watchStop(onPress: () => void): Promise<'registered' | 'unsupported'>
  /** Stops watching the hotkey. Called when the run ends. */
  release(): void
}

/** Whether two readings are the same window showing the same thing. A browser keeps one window for all its tabs, so
 *  its number alone does not tell one page from another. */
export const sameWindow = (a: DesktopWindow | null, b: DesktopWindow | null): boolean =>
  a?.id === b?.id && a?.title === b?.title && a?.app === b?.app

/** How long typing `text` may take beside what the program needs anyway: several times the 12 ms xdotool waits after
 *  each character, so that a long text is not cut off part way and typed again. */
export const typingTimeMs = (text: string): number => text.length * 50
