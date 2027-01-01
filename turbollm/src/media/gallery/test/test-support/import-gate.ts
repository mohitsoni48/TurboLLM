// The import hold of MGGL-C-043.2 (test-support TSUP-C-012.1; seam plan sections 4.8 and 6.3), passed to the gallery
// boot seam as `importHold`, so a restart keeps it. It stops an archive import right after its first item is
// registered, until the test releases it, and keeps every later item waiting until a promise the test names settles
// (the daemon's stop), so a test can begin the stop while the import is known to be unfinished.
import type { ImportHold } from '../../import/archive-import'
import { Signal } from '../../../test/test-support/deadline'

export class ImportGate implements ImportHold {
  private readonly firstItem = new Signal('import-gate', 'the import registered no first item')
  private readonly released = new Signal('import-gate', 'the test did not release the held import')
  private laterItems: Promise<void> = Promise.resolve()

  /** Resolves once the import has registered its first item and is held there. */
  reached(deadlineMs?: number): Promise<void> {
    return this.firstItem.wait(deadlineMs)
  }

  /** Lets the import go on past its first item. */
  release(): void {
    this.released.fire()
  }

  /** Keeps the second and every later item waiting until `settles` settles, fulfilled or rejected. */
  holdLaterItemsUntil(settles: Promise<unknown>): void {
    this.laterItems = settles.then(
      () => undefined,
      () => undefined,
    )
  }

  afterItem(registered: number): Promise<void> {
    if (registered > 1) return this.laterItems
    this.firstItem.fire()
    return this.released.wait()
  }
}
