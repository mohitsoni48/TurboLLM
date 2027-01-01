// Items whose files must stay on disk while something reads them past a delete (P4): a with-media export streams
// every file its chat file already describes, so a delete during the export does not take a file out from under it.
// The orphan sweep skips pinned items; each pin is released when its reader ends.

export class MediaPins {
  private readonly counts = new Map<string, number>()

  /** Pins every item in `ids`; the answer releases them, once. */
  pin(ids: readonly string[]): () => void {
    for (const id of ids) this.counts.set(id, (this.counts.get(id) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      for (const id of ids) {
        const left = (this.counts.get(id) ?? 1) - 1
        if (left > 0) this.counts.set(id, left)
        else this.counts.delete(id)
      }
    }
  }

  has(id: string): boolean {
    return this.counts.has(id)
  }
}
