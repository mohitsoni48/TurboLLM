// The media API module (media-generation/api): the image request flow, the video endpoints and their records, built
// once per daemon on the parent's media module and handed to the gateway's /v1 dispatcher through MediaWiring.
import type { MediaClock } from '../clock'
import type { Mode } from '../domain/values'
import type { MediaModule } from '../media-module'
import { ApiVideoRepository } from './api-video-repository'
import type { InstalledWorkflows } from './domain/api-request'
import { ImageRequests } from './image-requests'
import { Videos } from './videos'

export class MediaApi {
  readonly images: ImageRequests
  readonly videos: Videos
  readonly installed: InstalledWorkflows

  constructor(
    readonly media: MediaModule,
    db: ConstructorParameters<typeof ApiVideoRepository>[0],
    clock: MediaClock,
  ) {
    this.images = new ImageRequests(media, clock)
    this.videos = new Videos({ media, repo: new ApiVideoRepository(db), clock })
    this.installed = { workflowIds: (mode: Mode) => installedWorkflowIds(media, mode) }
  }

  stop(): void {
    this.images.stop()
  }
}

/** A mode's default and every workflow imported for it: a `model` naming one runs it (MGAP-C-011.2). */
function installedWorkflowIds(media: MediaModule, mode: Mode): string[] {
  const imported = media.workflows?.catalog.importedOf(mode).map((now) => now.record.id) ?? []
  return [`default.${mode}`, ...imported]
}
