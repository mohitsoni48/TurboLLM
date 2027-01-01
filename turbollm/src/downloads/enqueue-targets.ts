// What an enqueue asks for, as the rows to create (spec 10 §3, §5-6): a raw address as one flat file, an HF resolve
// address or repo file expanded into every concrete file (split shards and the shared mmproj) under the repo's folder,
// or a file under an explicit subfolder. A file a live row holds gets no second row; that row is handed back as held.
// The disk rule is checked before any row exists, so a refusal creates none.
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { HfModelFiles } from '../hf/hf'
import { assertInsideModelDir, repoSubdir, safeRelativeSubdir } from './destinations'
import type { DiskRule } from './disk-guard'
import type { DownloadRows } from './download-rows'
import { DownloadError, type DownloadRecord, type EnqueueInput, MAX_FOLDER_FILES, type RowTarget, SINGLE_FILE_MODEL_RE } from './download-types'
import { hfResolveUrl, normalizeHfBlobUrl, parseHfResolveUrl, safePathname } from './hf-addresses'

export type ExpandModel = (repo: string, rfilename: string, rev?: string) => Promise<HfModelFiles>

interface RepoFileAsk {
  repo: string
  rfilename: string
  rev: string
  explicitSubdir: string
}

export class EnqueueTargets {
  constructor(
    private readonly rows: DownloadRows,
    private readonly disk: DiskRule,
    private readonly expand?: ExpandModel,
  ) {}

  /** The rows to create in the model folder `dir`; live rows already holding a file are pushed to `held`. */
  async resolve(dir: string, input: EnqueueInput, held: DownloadRecord[]): Promise<RowTarget[]> {
    const ask: RepoFileAsk = { repo: (input.repo ?? '').trim(), rfilename: (input.rfilename ?? '').trim(), rev: 'main', explicitSubdir: safeRelativeSubdir(input.subdir) }
    if (input.url) {
      const u = normalizeHfBlobUrl(input.url.trim())
      if (!/^https?:\/\//i.test(u)) throw new DownloadError('invalid_url', 'URL must start with http:// or https://.')
      // An HF resolve URL carries a repo, revision and file path: the import gets the same folder, shard and mmproj
      // handling as a Discover download, at the exact revision linked.
      const hf = parseHfResolveUrl(u)
      if (!hf) return this.rawAddress(dir, u, input, held)
      Object.assign(ask, hf)
    }
    assertRepoFile(ask)
    if (ask.explicitSubdir || !this.expand) return this.subdirFile(dir, ask, input, held)
    return this.expanded(dir, ask, input, held, this.expand)
  }

  /** A non-HF host: one flat file, its repo structure unknowable. */
  private rawAddress(dir: string, u: string, input: EnqueueInput, held: DownloadRecord[]): RowTarget[] {
    const explicitSubdir = safeRelativeSubdir(input.subdir)
    const path = safePathname(u)
    if (!explicitSubdir && !SINGLE_FILE_MODEL_RE.test(path)) throw new DownloadError('invalid_url', 'URL must point to a .gguf or .litertlm model file.')
    const filename = basename(path)
    if (!explicitSubdir && !SINGLE_FILE_MODEL_RE.test(filename)) {
      throw new DownloadError('invalid_url', 'Could not derive a .gguf or .litertlm filename from that URL.')
    }
    const destDir = explicitSubdir ? join(dir, explicitSubdir) : dir
    assertInsideModelDir(dir, destDir)
    mkdirSync(destDir, { recursive: true })
    if ((input.size ?? 0) > 0) this.disk.assertFits(dir, input.size!)
    const dest = join(destDir, filename)
    const live = this.rows.liveAt(dest)
    if (live) {
      // A raw URL lands flat in the folder, so the row holding that file can be another URL's that saves the same
      // file name. Only the same URL is this download; another is refused. The message names no host: it reaches
      // remote callers.
      if (live.url !== u) {
        throw new DownloadError('download_in_progress', `Another download is already saving ${filename} in this folder. Discard it in Downloads, or wait for it to finish.`)
      }
      held.push(live)
      return []
    }
    // The finished file is renamed over dest, and a URL's file name says nothing about whose file is there (two hosts'
    // ggml-model-q4_0.gguf): saved as this one, the model already in the folder was gone without a word.
    if (existsSync(dest)) {
      throw new DownloadError('file_exists', `${filename} is already in this model folder. Delete or rename that file first.`)
    }
    return [{ name: filename, repo: '', url: u, dest, total: input.size ?? 0, sha256: input.sha256 }]
  }

  /** Safetensors and MLX: each component file enqueued by itself under its subfolder, with no expansion. */
  private subdirFile(dir: string, ask: RepoFileAsk, input: EnqueueInput, held: DownloadRecord[]): RowTarget[] {
    if (Array.isArray(input.folder?.files) && input.folder.files.length > MAX_FOLDER_FILES) {
      throw new DownloadError('invalid_request', `A folder download may list at most ${MAX_FOLDER_FILES} files.`)
    }
    const filename = basename(ask.rfilename)
    const destDir = join(dir, ask.explicitSubdir || repoSubdir(ask.repo))
    assertInsideModelDir(dir, destDir)
    mkdirSync(destDir, { recursive: true })
    const dest = join(destDir, filename)
    const live = this.rows.liveAt(dest)
    if (live) {
      held.push(live)
      return []
    }
    // A whole-folder download's files each check what is left of the folder, never less than their own size.
    const need = Math.max(input.size ?? 0, this.rows.folderToFetch(dir, input.folder))
    if (need > 0) this.disk.assertFits(dir, need)
    return [{ name: filename, repo: ask.repo, url: hfResolveUrl(ask.repo, ask.rev, ask.rfilename), dest, total: input.size ?? 0, sha256: input.sha256 }]
  }

  /** A single-file model expanded into every concrete file, each model in its own <owner>/<repo>/<repo-subdir> folder. */
  private async expanded(dir: string, ask: RepoFileAsk, input: EnqueueInput, held: DownloadRecord[], expand: ExpandModel): Promise<RowTarget[]> {
    const { dir: modelDir, files, commit } = await expand(ask.repo, ask.rfilename, ask.rev)
    // The expander's dir is HF-derived (or the caller's own rfilename): sanitised so it can never leave the folder.
    const destDir = join(dir, repoSubdir(ask.repo), repoSubdir(modelDir))
    assertInsideModelDir(dir, destDir)
    mkdirSync(destDir, { recursive: true })
    const targets = files
      .map((f) => ({ f, dest: join(destDir, basename(f.rfilename)) }))
      .filter(({ f }) => !(input.excludeMmproj && f.mmproj))
      .filter(({ f, dest }) => this.stillToFetch(f, dest, held))
    if (targets.length === 0) return []
    const totalBytes = targets.reduce((s, { f }) => s + (f.size || 0), 0)
    if (totalBytes > 0) this.disk.assertFits(dir, totalBytes)
    // From the commit the expander read the files at, not the branch: a Resume after the repo moved on still gets the
    // bytes it started.
    return targets.map(({ f, dest }) => ({ name: basename(f.rfilename), repo: ask.repo, url: hfResolveUrl(ask.repo, commit ?? ask.rev, f.rfilename), dest, total: f.size || 0, sha256: f.sha256 }))
  }

  /** False for a file a live row holds (pushed to `held`) and for a shared mmproj already complete on disk. */
  private stillToFetch(f: HfModelFiles['files'][number], dest: string, held: DownloadRecord[]): boolean {
    const live = this.rows.liveAt(dest)
    if (live) {
      held.push(live)
      return false
    }
    if (!f.mmproj || !existsSync(dest)) return true
    if (f.size <= 0) return false
    try {
      return statSync(dest).size !== f.size
    } catch {
      return true // unreadable now: fetched again, as an incomplete one is
    }
  }
}

/** HF repos are always `owner/name`, with a single-file model unless a subfolder is given, and no `..` segment that
 *  would climb out of the model folder. */
function assertRepoFile(ask: RepoFileAsk): void {
  if (!ask.repo.includes('/') || !ask.rfilename) throw new DownloadError('invalid_request', 'repo and rfilename are required.')
  if (ask.rfilename.split(/[\\/]/).includes('..')) throw new DownloadError('invalid_request', 'The file path must not contain ".." segments.')
  if (!ask.explicitSubdir && !SINGLE_FILE_MODEL_RE.test(ask.rfilename)) {
    throw new DownloadError('invalid_url', 'The file must be a .gguf or .litertlm model file.')
  }
}
