// media-generation/nsfw-blur at daemon boot (plan section 5.3): the module over the media module, reading "Blur NSFW
// results" from the config store and following its writes. The boot seam `BootOptions.media.nsfw` names the classifier
// install directory and runtime; without it the release build's install beside the daemon (`dist/nsfw/`) and the
// shipped ONNX runtime are used.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ConversationStore } from '../../chat/db'
import type { ConfigStore } from '../../config/config'
import { mediaGenerationOf } from '../../config/config'
import type { MediaClock } from '../clock'
import type { MediaModule } from '../media-module'
import type { ClassifierRuntime } from './classifier/classifier-runtime'
import { OnnxClassifierRuntime } from './classifier/onnx-classifier'
import { DefaultFrameReader } from './frames/frame-reader'
import { NsfwModule } from './nsfw-module'

/** The boot seam: the classifier install directory (holding `nsfw/classifier.json`) and the runtime. */
export interface NsfwBootOptions {
  install?: string
  runtime?: unknown
}

/** The release build's install: the folder the daemon's bundle runs from (`dist/`); from source, `turbollm/dist`. */
function shippedInstall(): string {
  const here = dirname(fileURLToPath(import.meta.url))
  return import.meta.url.endsWith('.ts') ? join(here, '..', '..', '..', 'dist') : here
}

export function bootNsfw(opts: { module: MediaModule; db: ConversationStore; store: ConfigStore; clock: MediaClock; nsfw?: NsfwBootOptions }): NsfwModule {
  const blur = () => mediaGenerationOf(opts.store.read()).blurNsfw === true
  return new NsfwModule({
    media: opts.module,
    db: opts.db.handle,
    clock: opts.clock,
    blur,
    onConfigUpdate: (listener) => opts.store.onUpdate(listener),
    install: opts.nsfw?.install ?? shippedInstall(),
    runtime: (opts.nsfw?.runtime as ClassifierRuntime | undefined) ?? new OnnxClassifierRuntime(),
    frames: new DefaultFrameReader(),
  })
}
