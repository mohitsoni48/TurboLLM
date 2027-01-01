// The media module's change feed (MGEN-C-021, MGEN-C-040-042, MGEN-C-057, MGEN-C-105): every job, queue,
// availability, model wait, preview and media notice goes through here, in the order it happened, to every
// subscriber relay. Each event names the credential identity of the record it is about, so a relay sends a link
// token only its own records (MGEN-C-071); `null` is an event every viewer may see.

export type MediaEventName =
  | 'mgen.job'
  | 'mgen.queue'
  | 'mgen.availability'
  | 'mgen.model_wait'
  | 'mgen.preview'
  | 'media.added'
  | 'media.deleted'
  | 'mgwf.capabilities'
  | 'mgwf.download'
  | 'media.verdict'
  | 'mgnb.state'

export interface MediaEvent {
  name: MediaEventName
  data: Record<string, unknown>
  /** The identity of the record's credential, or null for an event about no one's record. */
  credential: string | null
}

/** A preview frame as the backend sent it; relays throttle and encode it per subscriber. */
export interface PreviewFrame {
  job: string
  seq: number
  mime: string
  bytes: Uint8Array
  credential: string
}

export interface MediaEventSink {
  publish(event: MediaEvent): void
  publishPreview(frame: PreviewFrame): void
}

export interface MediaEventListener {
  event(event: MediaEvent): void
  preview(frame: PreviewFrame): void
}

export class MediaEventHub implements MediaEventSink {
  private readonly listeners = new Set<MediaEventListener>()

  publish(event: MediaEvent): void {
    for (const listener of this.listeners) listener.event(event)
  }

  publishPreview(frame: PreviewFrame): void {
    for (const listener of this.listeners) listener.preview(frame)
  }

  subscribe(listener: MediaEventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
