// The per-request code-routine trust decision of the chat turns (route-modules RTMD-C-005.9, RTMD-C-014.9): its own
// module, the one both the send and the continue route call it from, and the one its tests drive.
//
// It used to be `!codeGateBlocks(c, d)` written out at both call sites, protected only by a structural test on the
// routes file's text. A reviewer defeated that with a vulnerability-preserving refactor (alias the import and shadow
// the name locally with a `() => false`), which left both call lines byte-identical while making the decision always
// true, with the whole suite green. Named and exported, the tests replace or drive THIS function out of THIS module,
// so any shadow, alias or rewrite of what the routes resolve it to is a test failure.
import type { Context } from 'hono'
import type { Deps } from '../../deps'
import { codeGateBlocks } from '../../routines/routine-routes'

/** Whether the request's caller may author a code-flavor routine from a chat turn: the bar POST and PUT
 *  /api/v1/routines hold their callers to, so the chat tool surface is not a softer door onto it. The chat routes are
 *  behind lanAuth only, which has an "open LAN" bypass codeAuth does not: a keyless LAN caller lands on `false`. */
export function chatCodeAuthorization(c: Context, d: Deps): boolean {
  return !codeGateBlocks(c, d)
}
