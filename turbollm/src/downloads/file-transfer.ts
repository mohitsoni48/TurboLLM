// One attempt of one row (DLSF-C-101): resume from its .part by Range with its validator as If-Range, settle a 416
// once, refuse a reply that names another version or does not continue the .part, stream the body to the .part, and
// check its size, SHA-256 and (for a GGUF of unknown length) its header. It resolves once the .part is verified and
// throws a DownloadError (or the transfer's own error) otherwise. A media model row whose source changed starts again
// from byte 0 at most once per attempt; the rules are the row's own options, not its caller's.
import { createHash, type Hash } from 'node:crypto'
import { createReadStream, createWriteStream, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { ggufCutShort } from '../native/gguf'
import { partSizeOf } from './destinations'
import type { DiskRule } from './disk-guard'
import type { DownloadClock } from './download-seams'
import { DownloadError, type DownloadRecord } from './download-types'
import { isHfCommitUrl, isHfOrigin } from './hf-addresses'
import type { DownloadGet } from './http-get'
import type { PrefixHash } from './prefix-hashes'
import { contentRangeFull, fileVersionOf, rangeContinues, sameFileVersion, strongValidator, unsatisfiedRangeLength, validatorChanged, versionChanged } from './resume-reply'

export interface TransferDeps {
  get: DownloadGet
  clock: DownloadClock
  authHeaders(): Record<string, string>
  disk: DiskRule
  /** Writes the download list after a change to the row that must survive a restart. */
  persist(): void
  /** Notes that body bytes of the row just arrived (the speed's stall check). */
  noteData(id: string, at: number): void
}

const NOT_CONTINUING =
  "The server's reply does not continue the partial file (the file may have changed on the server since this download started). Removed the partial file: resume to download it again."

/** Fetches `rec` into its .part until the .part is verified, restarting a media row once on a changed source. */
export async function transferRow(rec: DownloadRecord, deps: TransferDeps, signal: AbortSignal, prefix: PrefixHash | undefined): Promise<void> {
  let restartsLeft = 1
  let known = prefix
  while ((await new RowTransfer(rec, deps, signal, restartsLeft > 0).fetch(known)) === 'restart') {
    restartsLeft--
    known = undefined
  }
}

type Outcome = 'verified' | 'restart'

class RowTransfer {
  private readonly part: string
  private startAt = 0
  private hash: Hash | null = null
  private readonly headers: Record<string, string>

  constructor(
    private readonly rec: DownloadRecord,
    private readonly deps: TransferDeps,
    private readonly signal: AbortSignal,
    private readonly mayRestart: boolean,
  ) {
    this.part = `${rec.dest}.part`
    this.headers = { ...deps.authHeaders() }
    // The HF token is for Hugging Face alone: a raw-URL import can name any host, even over plain http://.
    if (!isHfOrigin(rec.url)) delete this.headers.Authorization
  }

  async fetch(prefix: PrefixHash | undefined): Promise<Outcome> {
    const { rec } = this
    this.startAt = partSizeOf(rec.dest)
    rec.received = this.startAt
    // The disk rule when a file starts, resumes or is retried, before anything is requested (MGWF-C-022.4).
    if (rec.total > 0) this.deps.disk.assertFits(dirname(this.part), Math.max(0, rec.total - this.startAt), rec)
    await this.hashPrefix(prefix)
    let res = await this.request()
    if (res.status === 416 && this.startAt > 0) {
      const settled = await this.settleUnsatisfiable(res)
      if (settled === 'verified') return 'verified'
      res = settled
    }
    const body = assertServed(res)
    if (this.sourceChanged(res)) return this.restartOrFail(body, new DownloadError('file_changed', `The file changed on the server since this download started. ${rec.repo ? 'Download it again from Discover.' : 'Import it again.'}`))
    const resuming = res.status === 206
    if (!resuming && this.startAt > 0) this.startOver() // a 200 to a Range: the server ignored it
    if (resuming && !this.continuesPart(res)) return this.restartOrFail(body, new DownloadError('download_failed', NOT_CONTINUING))
    const clen = this.recordVersion(res, resuming)
    // Content-length is often the first real size seen (a raw URL, an expansion without sizes): checked before any byte.
    if (clen > 0) this.deps.disk.assertFits(dirname(this.part), clen, rec)
    await this.stream(body)
    await this.verify()
    return 'verified'
  }

  /** A resume's SHA-256 covers the whole file: the prefix already in the .part, hashed before the request (the queue
   *  hashed it while the row waited, or it is streamed here), so a stale prefix fails the checksum. */
  private async hashPrefix(prefix: PrefixHash | undefined): Promise<void> {
    if (!this.rec.sha256) return
    if (prefix?.hash && prefix.bytes === this.startAt) {
      this.hash = prefix.hash
      return
    }
    this.hash = createHash('sha256')
    if (this.startAt === 0) return
    for await (const chunk of createReadStream(this.part, { end: this.startAt - 1 })) {
      if (this.signal.aborted) break // cancelled mid-hash: the request rejects with AbortError
      this.hash.update(chunk as Buffer)
    }
  }

  private request(): Promise<Response> {
    if (this.startAt > 0) {
      this.headers.Range = `bytes=${this.startAt}-`
      // Only the rest of the same file: a server whose file changed answers 200 with the whole new file.
      if (this.rec.validator) this.headers['If-Range'] = this.rec.validator
    } else {
      delete this.headers.Range
      delete this.headers['If-Range']
    }
    return this.deps.get(this.rec.url, { headers: this.headers, signal: this.signal, timers: this.deps.clock })
  }

  /** A 416 to a resume (DLSF-C-003): a .part that passes the size and SHA-256 checks is the file; anything else is
   *  removed, the row's total becomes the length the 416 names (unknown without one), persisted at once, and the file is
   *  requested once from byte 0 without a range. */
  private async settleUnsatisfiable(res: Response): Promise<Response | 'verified'> {
    const { rec } = this
    await cancelBody(res)
    if (this.hash && (rec.total <= 0 || this.startAt === rec.total) && this.hash.digest('hex') === rec.sha256) return 'verified'
    this.startOver()
    rec.total = unsatisfiedRangeLength(res.headers.get('content-range'))
    this.deps.persist()
    return this.request()
  }

  /** A row with a SHA-256 can only ever finish as the version that hash names: a reply naming another version cannot
   *  pass it. Not for a Hugging Face commit address, whose bytes never change whatever its CDN's ETag says; nor for a
   *  row from an older list with no file version to compare. */
  private sourceChanged(res: Response): boolean {
    const { rec } = this
    return !!rec.sha256 && rec.fileVersion !== undefined && !isHfCommitUrl(rec.url) && versionChanged(rec.fileVersion, res.headers)
  }

  /** A 206 continues the .part only under the same validator and file version, from its length to the file's end. */
  private continuesPart(res: Response): boolean {
    const { rec } = this
    if (rec.validator !== undefined && validatorChanged(rec.validator, res.headers)) return false
    if (rec.fileVersion !== undefined && versionChanged(rec.fileVersion, res.headers)) return false
    return rangeContinues(res.headers.get('content-range'), this.startAt, rec.total)
  }

  /** The .part holds another version: removed; a media row starts again from byte 0 once, any other row fails. */
  private async restartOrFail(body: ReadableStream<Uint8Array>, failure: DownloadError): Promise<Outcome> {
    await body.cancel().catch(() => undefined)
    rmSync(this.part, { force: true })
    this.rec.received = 0
    if (this.rec.onSourceChange !== 'restart' || !this.mayRestart) throw failure
    this.rec.fileVersion = undefined
    this.rec.validator = undefined
    this.deps.persist()
    return 'restart'
  }

  private startOver(): void {
    rmSync(this.part, { force: true })
    this.startAt = 0
    this.rec.received = 0
    if (this.hash) this.hash = createHash('sha256') // the hashed prefix is gone with the .part
  }

  /** Records which version of the file the .part now holds and its full length, persisted at once when they changed: a
   *  restart mid-download is exactly when they are needed. Returns the reply's content-length. */
  private recordVersion(res: Response, resuming: boolean): number {
    const { rec } = this
    const clen = Number(res.headers.get('content-length') ?? 0)
    // A 206 names the full length itself; offset + content-length would take a short body for the whole file.
    const rangeFull = resuming ? contentRangeFull(res.headers.get('content-range')) : 0
    const total = rangeFull > 0 ? rangeFull : clen > 0 ? (resuming ? this.startAt + clen : clen) : rec.total
    const validator = strongValidator(res.headers) ?? (resuming ? rec.validator : undefined)
    const fileVersion = resuming ? (rec.fileVersion ?? fileVersionOf(res.headers)) : fileVersionOf(res.headers)
    if (validator !== rec.validator || total !== rec.total || !sameFileVersion(fileVersion, rec.fileVersion)) {
      rec.validator = validator
      rec.fileVersion = fileVersion
      rec.total = total
      this.deps.persist()
    }
    return clen
  }

  /** The body streamed to the .part with backpressure (never held whole), counting bytes and the speed. */
  private async stream(webBody: ReadableStream<Uint8Array>): Promise<void> {
    const { rec, deps } = this
    let lastTick = deps.clock.now()
    let lastBytes = this.startAt
    deps.noteData(rec.id, lastTick)
    const body = Readable.fromWeb(webBody as Parameters<typeof Readable.fromWeb>[0])
    body.on('data', (chunk: Buffer) => {
      rec.received += chunk.length
      this.hash?.update(chunk)
      const now = deps.clock.now()
      deps.noteData(rec.id, now)
      if (now - lastTick < 500) return
      rec.bytesPerSec = ((rec.received - lastBytes) / (now - lastTick)) * 1000
      lastTick = now
      lastBytes = rec.received
    })
    const out = createWriteStream(this.part, { flags: this.startAt > 0 ? 'a' : 'w' })
    await pipeline(body, out, { signal: this.signal })
  }

  /** Size, SHA-256 and GGUF checks of a fully streamed body (DLSF-C-005). */
  private async verify(): Promise<void> {
    const { rec } = this
    // A media row whose body ended short kept a good prefix (a dropped connection): Try again asks for the rest.
    if (rec.group !== undefined && rec.total > 0 && rec.received < rec.total) {
      throw new DownloadError('download_incomplete', 'The connection closed before the whole file arrived. Try again to download the rest.')
    }
    if (rec.total > 0 && rec.received !== rec.total) this.discard(new DownloadError('size_mismatch', 'Download corrupt — size did not match. Removed the partial file: resume to download it again.'))
    if (this.hash && rec.sha256 && this.hash.digest('hex') !== rec.sha256) {
      this.discard(new DownloadError('checksum_failed', 'Checksum failed — the downloaded file was corrupt. Removed the partial file: resume to download it again.'))
    }
    // A reply with no length ends when the server closes the connection, as a cut one does: a GGUF's header says how
    // long the file must be, so one whose length was never known is checked. The good prefix is kept for Resume.
    if (rec.total <= 0 && /\.gguf$/i.test(rec.dest) && (await ggufCutShort(this.part, rec.received))) {
      throw new DownloadError('download_incomplete', 'The server closed the connection before the whole file arrived. Resume to download the rest.')
    }
  }

  /** Removes the .part, so the row counts none of its bytes any more, and fails with `failure`. */
  private discard(failure: DownloadError): never {
    rmSync(this.part, { force: true })
    this.rec.received = 0
    throw failure
  }
}

/** The reply's body once its status says it serves the file. */
function assertServed(res: Response): ReadableStream<Uint8Array> {
  if (res.status === 401) throw new DownloadError('hf_unauthorized', 'Your Hugging Face token was rejected.')
  if (res.status === 403) throw new DownloadError('hf_gated', 'This repository is gated — accept its license and add your token.')
  if (!res.ok && res.status !== 206) throw new DownloadError('download_failed', `Download failed (HTTP ${res.status}).`)
  if (!res.body) throw new DownloadError('download_failed', 'Empty response body.')
  return res.body
}

async function cancelBody(res: Response): Promise<void> {
  await res.body?.cancel().catch(() => undefined)
}
