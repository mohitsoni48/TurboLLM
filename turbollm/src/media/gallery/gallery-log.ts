// The gallery's operational log lines (MGGL-C-105, MGGL-C-106, MGGL-C-107): one line per export, import and confirmed
// delete, naming IDs, counts, sizes and the outcome, never prompt text or a file name.

export interface GalleryLog {
  exported(conversationId: string, form: 'text' | 'media', files: number, bytes: number, outcome: string): void
  imported(conversationId: string, items: number, skipped: number, bytes: number, outcome: string): void
  deleted(mediaId: string, originKind: string, outcome: string): void
}

/** One write per line, straight to the daemon's output. */
function line(text: string): void {
  process.stdout.write(`${text}\n`)
}

export const consoleGalleryLog: GalleryLog = {
  exported: (conversationId, form, files, bytes, outcome) => line(`[gallery] export of chat ${conversationId}: form ${form}, ${files} files, ${bytes} bytes, ${outcome}`),
  imported: (conversationId, items, skipped, bytes, outcome) => line(`[gallery] import into new chat ${conversationId}: ${items} items, ${skipped} skipped, ${bytes} bytes, ${outcome}`),
  deleted: (mediaId, originKind, outcome) => line(`[gallery] media ${mediaId} (origin ${originKind}) ${outcome}`),
}
