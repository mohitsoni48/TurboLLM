// A message row's stored attachments value read for the attachment cleanup (error surfacing ERRS-C-005, ERRS-C-107).
// The cleanup deletes files no row names, so a value it cannot read is not "names nothing": it fails closed, and the
// run then deletes no attachment file at all.

export type AttachmentList = { kind: 'list'; attachments: string[] } | { kind: 'unreadable' }

/** The value as a list of attachment texts, or unreadable when it is not JSON, not a list, or holds any entry that is
 *  not text. */
export function readAttachmentList(json: string): AttachmentList {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return { kind: 'unreadable' }
  }
  if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === 'string')) return { kind: 'unreadable' }
  return { kind: 'list', attachments: parsed }
}
