// Chat message shapes the daemon stores and the web app reads: types only, shared by the daemon (chat/db.ts) and the
// web app (lib/chat-types.ts, through the `@contract/*` alias), so a field added on one side is there on the other.
// Declare nothing here that needs a runtime import: contract.test.ts rejects it.

/** A file a run_python call handed back (GitHub #52). */
export interface ToolOutput {
  /** The name the code saved it under, made plain for showing and downloading (`résumé.csv` is `resume.csv`, and a
   *  second `data.csv` beside `Data.csv` is `data-2.csv`). */
  name: string
  /** The name the code saved it under in the sandbox's folder, when `name` is not that name: a fresh sandbox gets the
   *  file back under it, where the code looks for it. Never shown. */
  sandboxName?: string
  /** Its attachment reference (`attachment:<id>`). */
  file: string
  /** Its size in bytes. */
  size: number
  /** A CSV with a cell a spreadsheet may run as a formula (one starting with = + - @, a tab or a carriage return, that
   *  is not a plain number). */
  formulaCells?: true
}

/** Why a call that waited at the approval gate never ran (MGCH-C-090, MGCH-C-091, MGCH-C-113): its wait ran out, the
 *  user declined it (or the tool was withheld for the rest of the turn, MGCH-C-092), or the turn ended while it
 *  waited. Only tools that show not run (the generate tools) record it. */
export type NotRunReason = 'expired' | 'declined' | 'stopped'
