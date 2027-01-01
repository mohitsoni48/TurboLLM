// Holds the background judging of a daemon booted on a used data folder until its caller listens. Such a boot judges
// the folder's pending items at once (nsfw-module.ts: the worker wakes in the constructor), and a `media.verdict` sent
// before the caller's first event subscription has opened never reaches it. The hold sits on the nsfw runtime seam:
// the given classifier's load waits for that subscription, or for the daemon's stop. A boot without a runtime seam
// (the shipped classifier) is not held.
import type { ClassifierManifest, ClassifierRuntime } from '../../nsfw/classifier/classifier-runtime'
import type { BootSeam } from './media-boot-seam'

export class JudgingHold {
  private readonly released: Promise<void>
  private release!: () => void

  private constructor() {
    this.released = new Promise<void>((resolve) => {
      this.release = resolve
    })
  }

  /** A hold that waits for the caller's first subscription. */
  static untilSubscribed(): JudgingHold {
    return new JudgingHold()
  }

  /** A hold that holds nothing (a boot on a new folder, which has nothing pending to judge). */
  static none(): JudgingHold {
    const hold = new JudgingHold()
    hold.release()
    return hold
  }

  /** `seam` with its nsfw runtime's loads held; the seam itself is left as given, for restarts to reuse. */
  over(seam: BootSeam): BootSeam {
    const nsfw = seam.media.nsfw
    if (!nsfw?.runtime) return seam
    return { ...seam, media: { ...seam.media, nsfw: { ...nsfw, runtime: this.held(nsfw.runtime as ClassifierRuntime) } } }
  }

  /** Lets the held loads go on once `opened` (a subscription's open) has settled. */
  releaseWhen(opened: Promise<unknown>): void {
    opened.then(this.release, this.release)
  }

  /** Lets the held loads go on now (the daemon stops). */
  releaseNow(): void {
    this.release()
  }

  private held(runtime: ClassifierRuntime): ClassifierRuntime {
    return {
      load: async (modelPath: string, manifest: ClassifierManifest) => {
        await this.released
        return runtime.load(modelPath, manifest)
      },
    }
  }
}
