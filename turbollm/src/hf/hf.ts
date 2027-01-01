// Hugging Face discovery client (spec 10 §1–4). Client↔HF direct (ADR-011): the
// daemon calls HF with the user's token; nothing routes through our infra. All
// GET responses are cached in-memory for 5 minutes (key = full URL) for graceful
// degradation. Network/auth failures surface as a typed HfError so routes can map
// them to a stable error envelope.
import { quantFromName } from '../native/gguf'
import { isSdkRow, readsOnlyLitertlm, type EngineFormatRef } from '../engines/compat'
import { detectJev } from '../models/jev'
import { litertlmQuantFromName, litertlmTarget, type LitertlmTarget } from '../models/litertlm'
import type { TextClassifierRuntime } from '../models/text-classifier'
import { DownloadError } from '../downloads/downloads'
import { findCheckpoints, MAX_CHECKPOINT_CONFIG_FETCHES, type HfCheckpoint } from './checkpoints'
import { isLayaEngineRepo, isLayaRepo, isOtherRuntimePort, layaRepoFiles } from './laya-repo'
import { repoIdOf } from './repo-id'
import { findTextClassificationRepos, type ListedModel } from './text-classification-search'

const BASE = 'https://huggingface.co'
const CACHE_TTL_MS = 5 * 60 * 1000
/** Every Hugging Face call here is a JSON/README read; the daemon's global dispatcher has no timeout of its own. */
const HF_REQUEST_TIMEOUT_MS = 30_000
/** Upper bound on cached responses. The TTL only decides freshness — an expired entry is kept as
 *  the fallback for when HF is unreachable — so without a cap every distinct search, repo, tree
 *  and model card would be held for the daemon's lifetime. The oldest-written entry goes first. */
const CACHE_MAX_ENTRIES = 200
/** HF pages the recursive tree listing at 1000 entries (directories included) behind a
 *  `Link: <…>; rel="next"` header. Followed up to this many pages (50k entries) — a bound, not a
 *  size any real model repo reaches. */
const TREE_MAX_PAGES = 50
/** Cap for the model card when read for sampling extraction (ADR-099). Much larger than the
 *  12k display cap because big model cards put their recommended-settings section deep in the
 *  card — e.g. Qwen3.5 cards run ~80–95k chars with the "recommended sampling parameters" block
 *  near char 64–80k. 120k keeps those in-window for the text scan while staying a bounded slice. */
const CARD_EXTRACT_MAX = 120000

/** Carries a machine-checkable `code` for the API error envelope. */
export class HfError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message)
    this.name = 'HfError'
  }
}

/** A search result row (spec 10 §2). `localCount` is overlaid by the route layer
 *  from the scan cache — the client itself has no view of the local library. */
export interface HfSearchItem {
  repo: string
  downloads: number
  likes: number
  updatedAt: string
  gated: boolean
  tags: string[]
  /** Only on {@link HfClient.searchTextClassification} rows: the engine the repo loads on (ADR-444). */
  textClassification?: { runtime: TextClassifierRuntime }
  /** HF's `pipeline_tag` for the repo, when it has one (e.g. 'text-generation', 'automatic-speech-recognition'). */
  pipelineTag?: string
}

/** Sort options for both search and browse (spec 10 §7 rewrite). 'best-match' is HF's
 *  own relevance ranking for a text query — it's a DISTINCT ordering from `sort=downloads`
 *  (verified against the live API), not just "no sort specified" as a synonym for one of
 *  the others. Browsing with no query has no notion of relevance, so it falls back to
 *  'trending' there (see {@link HfClient.browseModels}). */
export type HfSortOption = 'best-match' | 'trending' | 'downloads' | 'likes' | 'modified' | 'created'

const SORT_PARAM: Record<Exclude<HfSortOption, 'best-match'>, string> = {
  trending: 'trendingScore',
  downloads: 'downloads',
  likes: 'likes',
  modified: 'lastModified',
  created: 'createdAt',
}

/** The HF `library` facet to filter by, adapted to the active engine row (spec 10 §2/§7)
 *  — NEVER hardcoded to GGUF, since the format that actually runs depends on the engine:
 *  - an in-app SDK row (ADR-462) by the formats its SDK engine reads: LiteRT-LM → litert-lm, else gguf
 *  - llama-server / koboldcpp / llamafile / TurboQuant (all llama.cpp-family) → gguf
 *  - mlx / rapid-mlx (same on-disk MLX format)                               → mlx (HF library tag)
 *  - vllm / sglang (HF safetensors directories)                               → no filter (all HF repos)
 *  - litert-lm (`.litertlm` bundles, e.g. the litert-community org)            → litert-lm
 *  Shared by `searchModels` and `browseModels` so the two never drift apart. */
function libraryFilterFor(engine?: EngineFormatRef): string {
  if (engine && isSdkRow(engine) && engine.sdkEngine) {
    return readsOnlyLitertlm(engine) ? LITERT_LM_FILTER : 'filter=gguf&'
  }
  const engineKind = engine?.kind
  if (engineKind === 'mlx' || engineKind === 'rapid-mlx' || engineKind === 'mlx-vlm') return 'filter=mlx&'
  if (engineKind === 'vllm' || engineKind === 'sglang') return ''
  if (engineKind === 'litert-lm') return LITERT_LM_FILTER
  return 'filter=gguf&'
}

const LITERT_LM_FILTER = 'filter=litert-lm&'

/** The rows a search shows for `engine`. On an SDK row searching `.litertlm` (ADR-462), the speech, voice and embedding
 *  bundles that share the litert-lm facet are dropped: they cannot chat, and that list is the first a new phone user
 *  sees. Vision-language and any-to-any bundles stay (they may answer text). Every other engine's rows are all kept. */
function chatRowsFor(engine: EngineFormatRef | undefined, rows: RawSearchItem[]): RawSearchItem[] {
  if (!engine || !isSdkRow(engine) || !readsOnlyLitertlm(engine)) return rows
  return rows.filter((m) => !isNonChatBundle(m))
}

/** A bundle that cannot chat, by its HF pipeline tag, any of its tags, or its name. Community re-uploads of the speech
 *  and voice bundles carry no pipeline tag at all (QA F-1), so the name of the model family is the only signal left. */
function isNonChatBundle(m: RawSearchItem): boolean {
  const tags = [m.pipeline_tag ?? '', ...(Array.isArray(m.tags) ? m.tags : [])]
  return tags.some((tag) => NON_CHAT_PIPELINES.has(tag)) || NON_CHAT_FAMILY_NAMES.test(repoIdOf(m))
}

const NON_CHAT_PIPELINES: ReadonlySet<string> = new Set([
  'automatic-speech-recognition',
  'text-to-speech',
  'feature-extraction',
  'sentence-similarity',
])

const NON_CHAT_FAMILY_NAMES = /embedding|whisper|parakeet|kokoro|moonshine/i

function toSearchItem(m: RawSearchItem): HfSearchItem {
  return {
    repo: repoIdOf(m),
    downloads: m.downloads ?? 0,
    likes: m.likes ?? 0,
    updatedAt: m.lastModified ?? m.createdAt ?? '',
    gated: m.gated === true || m.gated === 'auto' || m.gated === 'manual',
    tags: Array.isArray(m.tags) ? m.tags : [],
    ...(typeof m.pipeline_tag === 'string' ? { pipelineTag: m.pipeline_tag } : {}),
  }
}

/** One logical file in a repo (spec 10 §3). For GGUF: split parts are grouped into
 *  a single entry with summed size and `parts` > 1. For safetensors repos (MLX /
 *  vLLM): each component file (safetensors + JSON) is its own entry with
 *  `safetensors: true`. */
export interface HfRepoFile {
  name: string
  quant: string
  sizeBytes: number
  parts: number
  mmproj: boolean
  /** True for safetensors component files (MLX and vLLM repos). */
  safetensors?: boolean
  /** True for LiteRT-LM bundle files (.litertlm) — one self-contained model per file. */
  litertlm?: boolean
  /** For a `.litertlm` bundle: the HARDWARE-VARIANT label ('GPU', 'Mediatek MT6993') — the
   *  build this bundle targets, from the name suffix its repo's bundles don't share.
   *  `quant` keeps the meaning it has everywhere else (the precision the name states —
   *  'INT4', 'Q8', '?', exactly what the library scanner's litertlmQuantFromName reads),
   *  so no field carries two meanings and Discover and the library agree on a file. */
  variant?: string
  /** For a `.litertlm` bundle: the hardware it was built for, from its name (ADR-462, litertlmTarget). */
  target?: LitertlmTarget
  /** For a `.litertlm` bundle in the repo-detail reply: whether this device runs it (litertlmRunsHere), computed by the
   *  route from the host it runs on. */
  runsHere?: boolean
  /** HF LFS sha256 when published in the tree metadata; used for integrity. */
  sha256?: string
  /** Download URL for the first/only part (resolve/main). */
  url: string
}

export interface HfRepoDetail {
  repo: string
  gated: boolean
  license: string
  downloads: number
  likes: number
  card: string
  files: HfRepoFile[]
  /** True when the repo is a safetensors model (no GGUFs — covers MLX and vLLM). */
  safetensors?: boolean
  /** True when the repo ships LiteRT-LM bundles (.litertlm) instead of GGUF/safetensors
   *  models — `files` then holds one self-contained entry per bundle (the litert-community
   *  convention: gpu/web/device variants of the same model in one repo). */
  litertlm?: boolean
  /** True for a Laya System One repo: `files` then holds its checkpoints' nested paths, and there are no
   *  `checkpoints` rows (./laya-repo). */
  laya?: boolean
  /** Every downloadable checkpoint folder of a safetensors repo (ADR-434 (h)), root first.
   *  Present only for safetensors repos; `files` above is unchanged either way. */
  checkpoints?: HfCheckpoint[]
}

/** One concrete file to fetch for a working GGUF model (spec 10 §3): a shard of a
 *  split group, or a shared mmproj projector. Repo-relative `rfilename` (the download
 *  manager builds the resolve URL). */
export interface HfDownloadFile {
  rfilename: string
  size: number
  sha256?: string
  /** True for the vision projector companion (mmproj-*.gguf). */
  mmproj: boolean
}

/** The result of expanding a chosen GGUF: the repo-relative directory the model lives
 *  in (`''` = repo root) and every file to fetch. All files are placed together under
 *  `<modelDir>/<owner>/<repo>/<dir>/` so the scanner groups a model's shards + mmproj. */
export interface HfModelFiles {
  dir: string
  files: HfDownloadFile[]
  /** The commit the files (and their sizes and sha256s) were read at: the one the requested
   *  revision pointed at then. The download manager fetches the files from it, so a download
   *  paused while its branch moves on still resumes the bytes it started. Absent when Hugging Face
   *  could not say, or the file was not found in the listing (the revision is used as given). */
  commit?: string
}

interface CacheRow {
  at: number
  value: unknown
}

const SPLIT_RE = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i
/** A GGUF named as a speculative-decoding draft or MTP head: the web's copy of this rule is
 *  web/src/lib/companion-file.ts, which says why it is this narrow. */
const DRAFT_FILE_RE = /^mtp(?=[-_.])|(?:^|[-_.])(?:draft|drafter|dflash|eagle3|mtp[-_]assistant)(?=[-_.])/i

/** A LiteRT-LM bundle — one self-contained model per `.litertlm` file. One definition
 *  shared by every branch that recognises the format (repo classification, expansion,
 *  variant labelling) so the extension can never drift between them. */
const LITERTLM_RE = /\.litertlm$/i

export class HfClient {
  private cache = new Map<string, CacheRow>()

  constructor(
    private tokenFn: () => string,
    private version: string,
  ) {}

  /** Search repos by text (spec 10 §2). Returns up to 30 rows. `sort` defaults to HF's own
   *  relevance ranking ('best-match' — omits `sort=` entirely, a genuinely different order
   *  from `sort=downloads`, not just an alias for it). Format filter adapts to the active
   *  engine row (never hardcoded to GGUF) — see {@link libraryFilterFor}. */
  async searchModels(query: string, engine?: EngineFormatRef, sort: HfSortOption = 'best-match'): Promise<HfSearchItem[]> {
    const filter = libraryFilterFor(engine)
    // The Laya engine is never the active engine (ADR-443), so a format-narrowed search would never show a Laya
    // repo it can run. Best-effort: a failed Laya search leaves the search as it was.
    const [raw, laya] = await Promise.all([
      this.getJson<RawSearchItem[]>(this.searchUrl(query, filter, sort)),
      filter ? this.getJson<RawSearchItem[]>(this.searchUrl(query, 'filter=laya&', sort)).catch(() => []) : Promise.resolve([]),
    ])
    const runnable = laya.filter(isLayaEngineRepo)
    const listed = new Set(runnable.map(repoIdOf))
    return [...runnable, ...chatRowsFor(engine, raw).filter((m) => !listed.has(repoIdOf(m)))].map(toSearchItem)
  }

  /** Discover's "Text classification" category (ADR-444): the Laya bundles and verified Jev (NLI) models matching
   *  `query`, whichever engine is active; an empty query browses the category. Rows as {@link searchModels}'s, each
   *  with the runtime it loads on. */
  async searchTextClassification(query: string, sort: HfSortOption = 'best-match'): Promise<HfSearchItem[]> {
    const repos = await findTextClassificationRepos(sort, {
      listModels: (params) => this.getJson<ListedModel[]>(this.searchUrl(query, `${params}&`, sort)),
      readConfig: (repo, dir) => this.getJson<unknown>(this.checkpointConfigUrl(repo, dir)),
    })
    return repos.map(({ model, runtime }) => ({ ...toSearchItem(model), textClassification: { runtime } }))
  }

  /** Up to 30 rows matching `query`; `filter` is '' or ends in '&'. */
  private searchUrl(query: string, filter: string, sort: HfSortOption): string {
    const sortParam = sort === 'best-match' ? '' : `sort=${SORT_PARAM[sort]}&direction=-1&`
    return `${BASE}/api/models?search=${encodeURIComponent(query.trim())}&${filter}${sortParam}limit=30&full=false`
  }

  /** Browse repos with no search term (spec 10 §7 rewrite) — the live equivalent of
   *  https://huggingface.co/models?library=gguf&sort=trending, replacing what used to be a
   *  hardcoded "Featured" list. 'best-match' has no meaning without a query, so it falls
   *  back to 'trending'. Format filter adapts to the active engine row, same as search. */
  async browseModels(sort: HfSortOption, engine?: EngineFormatRef, limit = 30): Promise<HfSearchItem[]> {
    const effective = sort === 'best-match' ? 'trending' : sort
    const url =
      `${BASE}/api/models?${libraryFilterFor(engine)}` +
      `sort=${SORT_PARAM[effective]}&direction=-1&limit=${limit}&full=false`
    const raw = await this.getJson<RawSearchItem[]>(url)
    return chatRowsFor(engine, raw).map(toSearchItem)
  }

  /** Repo detail (spec 10 §3): card data + the model file tree — GGUF quants (split parts
   *  grouped, quant/mmproj detected per file), safetensors components (MLX / vLLM), or
   *  `.litertlm` bundles (LiteRT-LM), with the format the repo actually ships. */
  async getRepo(repo: string): Promise<HfRepoDetail> {
    const info = await this.getJson<RawRepoInfo>(`${BASE}/api/models/${repo}`)
    const tree = await this.getJson<RawTreeEntry[]>(`${BASE}/api/models/${repo}/tree/main?recursive=true`, TREE_MAX_PAGES)

    const ggufEntries = tree.filter((e) => e.type === 'file' && /\.gguf$/i.test(e.path))
    const safetensorsEntries = tree.filter((e) => e.type === 'file' && /\.safetensors$/i.test(e.path))
    const litertlmEntries = tree.filter((e) => e.type === 'file' && LITERTLM_RE.test(e.path))

    // Safetensors repo (MLX or vLLM): has safetensors weights but no GGUFs.
    const isSafetensors = ggufEntries.length === 0 && safetensorsEntries.length > 0
    // LiteRT-LM repo: .litertlm bundles and no OTHER loadable format — the litert-community
    // convention (one repo, gpu/web/device variants of one model). A repo can also ship a
    // stray `.safetensors` beside its bundles (original weights, an adapter): without a
    // root config.json those weights are not a loadable HF directory either, so the
    // bundles win and the repo classifies as litertlm — classifying it safetensors would
    // hand the LiteRT-LM engine (Discover was filtered to library=litert-lm) a directory
    // download it cannot load. With a config.json the safetensors branch keeps today's
    // classification, and a bundle-only repo that used to fall through to groupFiles()
    // with zero GGUFs (rendering as an empty "No GGUF files found" dead end) resolves too.
    const hasModelConfig = tree.some((e) => e.type === 'file' && e.path === 'config.json')
    const isLitertlm =
      ggufEntries.length === 0 && litertlmEntries.length > 0 && (safetensorsEntries.length === 0 || !hasModelConfig)

    let files: HfRepoFile[]
    let safetensors: boolean | undefined
    let litertlm: boolean | undefined
    let checkpoints: HfCheckpoint[] | undefined
    const laya = isSafetensors && !isLitertlm && isLayaRepo(tree) && !isOtherRuntimePort(info)
    if (laya) {
      safetensors = true
      files = layaRepoFiles(tree, (path) => this.fileUrl(repo, path))
    } else if (isSafetensors && !isLitertlm) {
      safetensors = true
      // Collect all component files: safetensors weights + JSON config/tokenizer files +
      // the chat template. Modern HF repos ship the chat template as a standalone
      // `chat_template.jinja` (current convention) rather than embedded in
      // tokenizer_config.json — omitting it here left every such repo's local download
      // permanently unable to chat (mlx-lm degrades gracefully without one, but engines
      // like Rapid-MLX/vLLM hard-fail — confirmed live with leonsarmiento/Qwen3.6-27B-3bit-mlx).
      const components = tree.filter(
        (e) =>
          e.type === 'file' &&
          (/\.safetensors$/i.test(e.path) || /\.json$/i.test(e.path) || /\.jinja$/i.test(e.path)) &&
          !e.path.includes('/'), // root-level only — no nested model card assets
      )
      files = components.map((e) => ({
        name: e.path,
        quant: 'mlx',
        sizeBytes: e.lfs?.size ?? e.size ?? 0,
        parts: 1,
        mmproj: false,
        safetensors: true,
        sha256: e.lfs?.oid,
        url: this.fileUrl(repo, e.path),
      }))
      // ADR-434 (h): the list above is ROOT-ONLY by design — dropping that filter would
      // flatten a multi-checkpoint repo into one folder and have its checkpoints overwrite
      // each other. The checkpoint rows are additive, and each downloads only its own files.
      checkpoints = await this.withJevBadges(repo, findCheckpoints(repo, tree, (path) => this.fileUrl(repo, path)))
    } else if (isLitertlm) {
      litertlm = true
      files = litertlmFiles(litertlmEntries, (path) => this.fileUrl(repo, path))
    } else {
      files = groupFiles(repo, ggufEntries)
    }

    const gated = info.gated === true || info.gated === 'auto' || info.gated === 'manual'
    const license =
      info.cardData?.license ??
      (info.tags?.find((t) => t.startsWith('license:'))?.slice('license:'.length) || '')

    return {
      repo,
      gated,
      license: typeof license === 'string' ? license : '',
      downloads: info.downloads ?? 0,
      likes: info.likes ?? 0,
      card: await this.getCard(repo),
      files,
      ...(safetensors ? { safetensors } : {}),
      ...(litertlm ? { litertlm } : {}),
      ...(laya ? { laya } : {}),
      ...(checkpoints ? { checkpoints } : {}),
    }
  }

  /** Marks the Jev checkpoints by reading each one's OWN config.json, in parallel and capped:
   *  a repo of training checkpoints can hold hundreds, and the rows past the cap simply carry
   *  no badge. An unreadable config is `jev: null` — never a failed repo view. */
  private async withJevBadges(repo: string, cps: Omit<HfCheckpoint, 'jev'>[]): Promise<HfCheckpoint[]> {
    const badges = await Promise.all(
      cps.slice(0, MAX_CHECKPOINT_CONFIG_FETCHES).map((cp) => this.jevBadge(repo, cp.dir)),
    )
    return cps.map((cp, i) => ({ ...cp, jev: badges[i] ?? null }))
  }

  private async jevBadge(repo: string, dir: string): Promise<HfCheckpoint['jev']> {
    try {
      const cfg = await this.getJson<unknown>(this.checkpointConfigUrl(repo, dir))
      const jev = detectJev(cfg)
      return jev ? { architecture: jev.architecture, verified: jev.verified } : null
    } catch {
      return null
    }
  }

  private checkpointConfigUrl(repo: string, dir: string): string {
    return `${BASE}/${repo}/resolve/main/${dir ? `${dir}/` : ''}config.json`
  }

  /** Expand a chosen single-file model into every concrete file needed for a working
   *  model (spec 10 §3). A GGUF becomes all shards of its split group (NNNNN-of-NNNNN)
   *  plus its mmproj vision projector — matching is scoped to the chosen file's OWN repo
   *  directory so a repo that organises quants in per-quant subfolders (e.g. `Q4_K_M/…`,
   *  `Q8_0/…`) never cross-matches another quant's identically-named shards, and the mmproj
   *  is preferred from the same directory (mirrors the scanner's per-directory pairing),
   *  falling back to the largest anywhere in the repo. A `.litertlm` bundle IS the whole
   *  model (weights + tokenizer + encoders in one file), so it expands to just itself.
   *  `rev` is the git revision (branch/tag/commit) the download targets. Best-effort: on
   *  any HF failure it returns just the one requested file. When the requested file is
   *  itself an mmproj, none is paired. */
  async expandModelFiles(repo: string, rfilename: string, rev = 'main'): Promise<HfModelFiles> {
    const wantBase = base(rfilename).toLowerCase()
    // A branch moves: a repo updated in place on `main` while a download was paused served another
    // file to the Resume, whose sha256 (read from the tree before) could never match it. So the
    // tree is read at the commit `rev` points at now, and the files are fetched from that commit.
    let commit = await this.commitOf(repo, rev)
    const treeAt = (r: string) =>
      this.getJson<RawTreeEntry[]>(`${BASE}/api/models/${repo}/tree/${encodeURIComponent(r)}?recursive=true`, TREE_MAX_PAGES)
    let tree: RawTreeEntry[]
    try {
      tree = await treeAt(commit ?? rev)
      // The commit is cached for CACHE_TTL_MS apart from the repo page's own listing of the branch
      // (getRepo's tree/main). After a push inside that window the page can list a file the cached
      // commit does not have yet, which fell back below to size 0, no sha256 and the branch URL: no
      // disk check and no integrity check. Asked again, uncached, the branch names a commit that has
      // it. A file the repo does not have costs this one lookup and falls back as before.
      const listed = tree.some(
        (e) => e.type === 'file' && (e.path === rfilename || base(e.path).toLowerCase() === wantBase),
      )
      if (!listed && commit !== undefined && commit !== rev) {
        commit = await this.commitOf(repo, rev, true)
        tree = await treeAt(commit ?? rev)
      }
    } catch {
      return { dir: dirOf(rfilename), files: [{ rfilename, size: 0, mmproj: wantBase.includes('mmproj') }] }
    }

    // A .litertlm bundle is one self-contained file: no split siblings to group, no mmproj
    // companion to pair. Resolve the full repo path — the UI sends a basename for unique
    // names (the GGUF-picker convention) or the full path when a basename is ambiguous —
    // plus size and sha256 from the tree so the enqueue disk-guard and the integrity
    // check actually run (a 0-size fallback would skip both). The exact-path match wins
    // first; the basename fallback exists for callers that only know the name — but NEVER
    // as a guess: when two bundles share that basename, size and sha256 would come from
    // whichever entry comes first, the caller's own sha256 is ignored on this path, and
    // the wrong variant would install silently with a passing integrity check. A typed
    // rejection instead (the caller — an older peer UI over Turbo Link, a raw API client
    // — must send the full repo path); a plain Error would surface as an 'internal' 500.
    if (LITERTLM_RE.test(rfilename)) {
      const exact = tree.find((e) => e.type === 'file' && e.path === rfilename)
      let chosen = exact
      if (!chosen) {
        const byBasename = tree.filter(
          (e) => e.type === 'file' && base(e.path).toLowerCase() === wantBase,
        )
        if (byBasename.length > 1) {
          throw new DownloadError(
            'invalid_request',
            `Ambiguous '.litertlm' name '${base(rfilename)}' — this repo has ${byBasename.length} bundles with that filename. Pass the full repo path (e.g. '${byBasename[0].path}').`,
          )
        }
        chosen = byBasename[0]
      }
      return {
        dir: dirOf(chosen?.path ?? rfilename),
        files: [
          {
            rfilename: chosen?.path ?? rfilename,
            size: chosen ? sizeOf(chosen) : 0,
            sha256: chosen?.lfs?.oid,
            mmproj: false,
          },
        ],
        ...(chosen && commit ? { commit } : {}),
      }
    }

    const ggufs = tree.filter((e) => e.type === 'file' && /\.gguf$/i.test(e.path))

    // Locate the chosen file: by its exact repo path when the caller sent one (a row whose
    // basename is shared across folders is listed by full path — see groupFiles), else by
    // basename (the UI carries a split group's first-shard basename; the tree recovers its full
    // repo path + siblings).
    const chosen =
      ggufs.find((e) => e.path === rfilename) ?? ggufs.find((e) => base(e.path).toLowerCase() === wantBase)
    if (!chosen) {
      // Requested file not in the tree — fall back to the name as given.
      return { dir: dirOf(rfilename), files: [{ rfilename, size: 0, mmproj: wantBase.includes('mmproj') }] }
    }

    const modelDir = dirOf(chosen.path)
    const inModelDir = (e: RawTreeEntry) => dirOf(e.path) === modelDir
    const files: HfDownloadFile[] = []

    const split = base(chosen.path).match(SPLIT_RE)
    if (split) {
      const prefix = split[1].toLowerCase()
      const total = split[3]
      for (const e of ggufs) {
        if (!inModelDir(e)) continue
        const sm = base(e.path).match(SPLIT_RE)
        if (sm && sm[1].toLowerCase() === prefix && sm[3] === total) {
          files.push({ rfilename: e.path, size: sizeOf(e), sha256: e.lfs?.oid, mmproj: false })
        }
      }
      files.sort((a, b) => a.rfilename.localeCompare(b.rfilename))
    } else {
      files.push({ rfilename: chosen.path, size: sizeOf(chosen), sha256: chosen.lfs?.oid, mmproj: false })
    }

    // Pair an mmproj projector with an actual model download (not with another mmproj or a draft model, which never
    // uses one): prefer one in the model's own directory, else the largest anywhere in the repo.
    if (!wantBase.includes('mmproj') && !DRAFT_FILE_RE.test(base(chosen.path))) {
      const projectors = ggufs.filter((e) => base(e.path).toLowerCase().includes('mmproj'))
      const sameDir = projectors.filter(inModelDir)
      const best = (sameDir.length ? sameDir : projectors).sort((a, b) => sizeOf(b) - sizeOf(a))[0]
      if (best) files.push({ rfilename: best.path, size: sizeOf(best), sha256: best.lfs?.oid, mmproj: true })
    }
    return { dir: modelDir, files, ...(commit ? { commit } : {}) }
  }

  /** The commit `rev` (a branch, a tag or a commit) of `repo` names now, from the model info's
   *  `sha` (asked for alone: `expand[]=sha`), or undefined when Hugging Face cannot say, which
   *  leaves the revision as given. Gated repos answer it without a token. `fresh` skips the
   *  cached answer. */
  private async commitOf(repo: string, rev: string, fresh = false): Promise<string | undefined> {
    if (/^[0-9a-f]{40}$/.test(rev)) return rev
    const url = `${BASE}/api/models/${repo}/revision/${encodeURIComponent(rev)}?expand%5B%5D=sha`
    if (fresh) this.cache.delete(url)
    try {
      const info = await this.getJson<{ sha?: unknown }>(url)
      return typeof info?.sha === 'string' && /^[0-9a-f]{40}$/.test(info.sha) ? info.sha : undefined
    } catch {
      return undefined
    }
  }

  /** Public model-card fetch (ADR-099): the cleaned README for `owner/repo`, or '' when
   *  missing/unreachable. Used by auto-tune to read recommended sampling from the card.
   *  Uses a LARGER cap than the display path: popular requanters (e.g. unsloth) put their
   *  recommended-settings section in the BACK HALF of a long card, past the 12k display cap —
   *  the extra window is what lets the heuristic actually find them (live-verified). */
  fetchModelCard(repo: string): Promise<string> {
    return this.getCard(repo, CARD_EXTRACT_MAX)
  }

  /** Fetch a repo's structured generation-params sidecar, if it has one — some quantizers
   *  (e.g. unsloth) publish a root-level `params` JSON file with the exact recommended
   *  sampling values (`{"temperature":1.0,"top_k":0,"top_p":1.0,"min_p":0.0,"stop":[…]}`)
   *  alongside the GGUF shards. When present this is a strictly better signal than the
   *  README heuristic/LLM extraction (exact values, no parsing/inference needed) — auto-tune
   *  tries it first. Tries `params` then the more standard `generation_config.json` name.
   *  Best-effort: '' when neither exists or the repo is unreachable, never throws. */
  async fetchGenerationParams(repo: string): Promise<string> {
    for (const name of ['params', 'generation_config.json']) {
      const url = `${BASE}/${repo}/raw/main/${name}`
      const now = Date.now()
      const hit = this.cache.get(url)
      if (hit && now - hit.at < CACHE_TTL_MS) return hit.value as string
      try {
        const res = await fetch(url, { headers: this.authHeaders(), redirect: 'follow', signal: AbortSignal.timeout(HF_REQUEST_TIMEOUT_MS) })
        if (!res.ok) continue
        const raw = await res.text()
        this.remember(url, { at: now, value: raw })
        return raw
      } catch {
      }
    }
    return ''
  }

  /** Resolve the upstream base model for a repo (ADR-099 base-model fallback): the `base_model`
   *  declared in the repo's HF card metadata. Most local GGUFs are third-party requants
   *  (lmstudio-community / unsloth / noctrex / …) whose card omits the author's recommended
   *  sampling — but they name the ORIGINAL model, whose card has it. Returns `owner/name`, or null
   *  when none is declared / unreachable. Handles the array form and the `base_model:[relation:]repo`
   *  tag form. Cached via {@link getJson}. */
  async baseModelOf(repo: string): Promise<string | null> {
    try {
      const info = await this.getJson<RawRepoInfo>(`${BASE}/api/models/${repo}`)
      const bm = info.cardData?.base_model
      const first = Array.isArray(bm) ? bm[0] : bm
      if (typeof first === 'string' && first.includes('/')) return first
      const tag = (info.tags ?? []).find((t) => t.startsWith('base_model:'))
      // Tag forms: `base_model:owner/repo` or newer `base_model:<relation>:owner/repo`.
      const fromTag = tag ? tag.split(':').pop() ?? '' : ''
      return fromTag.includes('/') ? fromTag : null
    } catch {
      return null
    }
  }

  /** Fetch the repo README (the model card), strip its YAML frontmatter, and cap the
   *  length. Best-effort — a missing/unreachable README yields '' rather than failing the
   *  whole repo-detail request. The full (up to {@link CARD_EXTRACT_MAX}) card is cached and
   *  each caller slices to its own `maxLen` (display 12k; extraction larger), so the two
   *  paths share one fetch without the cache returning a too-short slice. */
  private async getCard(repo: string, maxLen = 12000): Promise<string> {
    const url = `${BASE}/${repo}/raw/main/README.md`
    const now = Date.now()
    const hit = this.cache.get(url)
    if (hit && now - hit.at < CACHE_TTL_MS) return (hit.value as string).slice(0, maxLen)
    try {
      const res = await fetch(url, { headers: this.authHeaders(), redirect: 'follow', signal: AbortSignal.timeout(HF_REQUEST_TIMEOUT_MS) })
      if (!res.ok) return ''
      const raw = await res.text()
      // Strip a leading `---\n…\n---` YAML frontmatter block, then cap (cache the full window).
      const full = raw.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim().slice(0, CARD_EXTRACT_MAX)
      this.remember(url, { at: now, value: full })
      return full.slice(0, maxLen)
    } catch {
      return ''
    }
  }

  /** Validate a token against HF whoami (spec 10 §4). Never throws on a bad token —
   *  returns { ok:false } so the Settings "Test" button can show a clean failure. */
  async testToken(token: string): Promise<{ ok: boolean; name?: string }> {
    const t = token.trim()
    if (!t) return { ok: false }
    let res: Response
    try {
      res = await fetch(`${BASE}/api/whoami-v2`, {
        headers: { Authorization: `Bearer ${t}`, 'User-Agent': `TurboLLM/${this.version}` },
        signal: AbortSignal.timeout(HF_REQUEST_TIMEOUT_MS),
      })
    } catch {
      throw new HfError('hf_unreachable', 'Hugging Face is unreachable — check your connection.')
    }
    if (!res.ok) return { ok: false }
    const who = (await res.json().catch(() => ({}))) as { name?: string; fullname?: string }
    return { ok: true, name: who.name ?? who.fullname }
  }

  /** Build the resolve URL for a repo file (spec 10 §1). */
  fileUrl(repo: string, rfilename: string): string {
    return `${BASE}/${repo}/resolve/main/${rfilename}`
  }

  /** Authorization header when a token is configured (for gated repos). */
  authHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'User-Agent': `TurboLLM/${this.version}` }
    const t = this.tokenFn().trim()
    if (t) headers.Authorization = `Bearer ${t}`
    return headers
  }

  // ── internals ──────────────────────────────────────────────────────────────

  /** Cached JSON GET. `maxPages` > 1 follows `Link: rel="next"` pagination (see
   *  {@link TREE_MAX_PAGES}) and caches the concatenated array as one value. */
  private async getJson<T>(url: string, maxPages = 1): Promise<T> {
    const now = Date.now()
    const hit = this.cache.get(url)
    if (hit && now - hit.at < CACHE_TTL_MS) return hit.value as T

    let res: Response
    try {
      res = await fetch(url, { headers: this.authHeaders(), redirect: 'follow', signal: AbortSignal.timeout(HF_REQUEST_TIMEOUT_MS) })
    } catch {
      // Graceful degradation: serve a stale cache entry if we have one.
      if (hit) return hit.value as T
      throw new HfError('hf_unreachable', 'Hugging Face is unreachable — check your connection.')
    }
    if (res.status === 403) {
      throw new HfError('hf_gated', 'This repository is gated — accept its license on huggingface.co and add your token.')
    }
    if (res.status === 401) {
      // HF returns 401 for a private OR non-existent repo when no token is sent.
      // Only a configured-but-rejected token is a real auth failure; otherwise this
      // is effectively "not found" (commonly a model folder name that doesn't match
      // its actual HF repo id).
      if (this.tokenFn().trim()) throw new HfError('hf_unauthorized', 'Your Hugging Face token was rejected.')
      throw new HfError('hf_not_found', 'Not found on Hugging Face — it may be private, or the name may not match its repo.')
    }
    if (res.status === 404) {
      throw new HfError('hf_not_found', 'This model was not found on Hugging Face.')
    }
    if (!res.ok) {
      // 5xx / 429 / anything else: a transient server-side problem, not "your repo".
      if (hit) return hit.value as T
      throw new HfError('hf_unreachable', `Hugging Face request failed (HTTP ${res.status}).`)
    }
    let value = (await res.json()) as T
    if (maxPages > 1 && Array.isArray(value)) {
      const all: unknown[] = value
      let next = nextPageUrl(res.headers.get('link'), url)
      for (let page = 1; next && page < maxPages; page++) {
        const r = await fetch(next, { headers: this.authHeaders(), redirect: 'follow', signal: AbortSignal.timeout(HF_REQUEST_TIMEOUT_MS) }).catch(() => null)
        const more: unknown = r?.ok ? await r.json().catch(() => null) : null
        if (!r || !Array.isArray(more)) {
          // A half-read listing must never pass (or be cached) as the whole repo.
          if (hit) return hit.value as T
          throw new HfError('hf_unreachable', 'Hugging Face is unreachable — check your connection.')
        }
        all.push(...more)
        next = nextPageUrl(r.headers.get('link'), next)
      }
      value = all as T
    }
    this.remember(url, { at: now, value })
    return value
  }

  /** Cache a response, evicting the oldest-written entries past {@link CACHE_MAX_ENTRIES}. */
  private remember(url: string, row: CacheRow): void {
    this.cache.delete(url) // re-insert, so a refreshed entry counts as the newest
    this.cache.set(url, row)
    while (this.cache.size > CACHE_MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value as string)
  }
}

/** The `rel="next"` target of an HTTP `Link` header, resolved against `current` — only when it
 *  stays on the same origin, since the request carries the user's HF token. */
function nextPageUrl(link: string | null, current: string): string | null {
  const m = link?.match(/<([^>]+)>\s*;[^,]*\brel="?next"?/i)
  if (!m) return null
  try {
    const u = new URL(m[1], current)
    return u.origin === new URL(current).origin ? u.toString() : null
  } catch {
    return null
  }
}

// ── tree → logical files ───────────────────────────────────────────────────

/** One raw row of HF's model list. Exported for `text-classification-search.ts`, which expands it. */
export interface RawSearchItem {
  id?: string
  modelId?: string
  library_name?: string
  downloads?: number
  likes?: number
  lastModified?: string
  createdAt?: string
  gated?: boolean | string
  tags?: string[]
  pipeline_tag?: string
}

interface RawRepoInfo {
  library_name?: string
  downloads?: number
  likes?: number
  gated?: boolean | string
  tags?: string[]
  cardData?: { license?: string; base_model?: string | string[] }
}

/** One raw entry of HF's recursive tree listing. Exported for `checkpoints.ts`, which works on
 *  the same tree `getRepo` fetches. */
export interface RawTreeEntry {
  type?: string
  path: string
  size?: number
  lfs?: { oid?: string; size?: number }
}

/** Group raw GGUF tree entries into logical files: split parts (NNNNN-of-NNNNN)
 *  collapse into one entry with summed size and parts>1; everything else is a
 *  single-part file. mmproj projectors are flagged separately (spec 10 §3). */
function groupFiles(repo: string, entries: RawTreeEntry[]): HfRepoFile[] {
  const splits = new Map<string, { parts: RawTreeEntry[]; total: number }>()
  const singles: RawTreeEntry[] = []
  for (const e of entries) {
    const m = base(e.path).match(SPLIT_RE)
    if (m) {
      // The directory is part of the key: per-quant subfolders (`Q4_K_M/model-00001-of-00003.gguf`
      // beside `Q8_0/model-00001-of-00003.gguf`) reuse one shard basename for different quants.
      const gkey = `${dirOf(e.path)}|${m[1]}|${m[3]}`
      const g = splits.get(gkey) ?? { parts: [], total: Number(m[3]) }
      g.parts.push(e)
      splits.set(gkey, g)
    } else {
      singles.push(e)
    }
  }

  const rows: Array<{ e: RawTreeEntry; parts: number; size?: number }> = singles.map((e) => ({ e, parts: 1 }))
  for (const { parts, total } of splits.values()) {
    parts.sort((a, b) => a.path.localeCompare(b.path))
    rows.push({ e: parts[0], parts: total, size: parts.reduce((s, p) => s + sizeOf(p), 0) })
  }
  // A basename shared across folders would make two rows indistinguishable, and a download by that
  // name resolves to whichever folder the tree lists first — those rows carry their full repo path
  // instead (as litertlmFiles does), which expandModelFiles matches exactly. Case-insensitive, like
  // expandModelFiles' basename match.
  const nameCount = new Map<string, number>()
  for (const { e } of rows) nameCount.set(base(e.path).toLowerCase(), (nameCount.get(base(e.path).toLowerCase()) ?? 0) + 1)
  const out = rows.map(({ e, parts, size }) =>
    fileFor(repo, e, (nameCount.get(base(e.path).toLowerCase()) ?? 0) > 1 ? e.path : base(e.path), parts, size),
  )
  // Recommended-first ordering is the UI's job; keep a stable name sort here.
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

function fileFor(
  repo: string,
  e: RawTreeEntry,
  name: string,
  parts: number,
  sizeOverride?: number,
): HfRepoFile {
  // From the basename: `name` is a full repo path when groupFiles had to disambiguate it, and a
  // folder must not read as a quant token or an mmproj.
  const mmproj = base(name).toLowerCase().includes('mmproj')
  return {
    name,
    quant: mmproj ? 'mmproj' : quantFromName(base(name)),
    sizeBytes: sizeOverride ?? sizeOf(e),
    parts,
    mmproj,
    sha256: e.lfs?.oid,
    url: `${BASE}/${repo}/resolve/main/${e.path}`,
  }
}

/** One HfRepoFile per `.litertlm` bundle. Each bundle is a complete standalone model
 *  (weights, tokenizer and, for multimodal models, the encoders in one file), so there is
 *  nothing to group and no mmproj to pair — unlike GGUFs, where a repo's files are quants
 *  of the same model, litert-community repos hold gpu/web/device VARIANTS, and `variant`
 *  carries that label so the same single-file picker the GGUF branch uses reads naturally
 *  for them, while `quant` holds the precision the name states ('INT4', '?') exactly as
 *  the library scanner reads it. `name` is the basename (the GGUF convention) so download
 *  provenance matches what the repo detail lists — EXCEPT when two bundles share a
 *  basename across subfolders: then every colliding entry carries its full repo path
 *  instead, so the picker's selection, the enqueue provenance and expandModelFiles'
 *  exact-path match all resolve the RIGHT bundle rather than whichever entry the basename
 *  fallback finds first (the Turbo Link file guard already accepts subfolder paths, so
 *  remote downloads keep working too). */
function litertlmFiles(entries: RawTreeEntry[], urlFor: (path: string) => string): HfRepoFile[] {
  const basenameCount = new Map<string, number>()
  for (const e of entries) {
    const b = base(e.path)
    basenameCount.set(b, (basenameCount.get(b) ?? 0) + 1)
  }
  // The label machinery's per-REPO inputs, derived once: every bundle's stem, and the
  // longest stem prefix they all share. Every entry's label is a pure slice against that
  // one prefix — deriving stems/prefix per entry rescanned the whole file list each time
  // for the same shared answer.
  const stems = entries.map((e) => e.path.replace(LITERTLM_RE, ''))
  const prefix = sharedStemPrefix(stems)
  return entries
    .map((e) => ({
      name: (basenameCount.get(base(e.path)) ?? 0) > 1 ? e.path : base(e.path),
      quant: litertlmQuantFromName(base(e.path)),
      variant: litertlmVariantLabel(prefix, e.path.replace(LITERTLM_RE, '')),
      target: litertlmTarget(e.path),
      sizeBytes: sizeOf(e),
      parts: 1,
      mmproj: false,
      litertlm: true,
      sha256: e.lfs?.oid,
      url: urlFor(e.path),
    }))
    .sort((a, b) => a.sizeBytes - b.sizeBytes)
}

/** The longest stem prefix every bundle in a repo shares, backed up to a token boundary
 *  so no suffix starts mid-word: '…_mt6989' beside '…_mt6991' shares '…_mt69', which as a
 *  prefix would read as a stray '89' fragment — it backs up to the last separator so the
 *  labels read 'MT6989'/'MT6991'. Empty when the bundles share no stem at all. */
function sharedStemPrefix(stems: string[]): string {
  let prefix = stems[0] ?? ''
  for (const s of stems) {
    while (prefix && !s.startsWith(prefix)) prefix = prefix.slice(0, -1)
  }
  // A prefix that cuts a token in half would leave every label starting mid-word — back
  // it up to the last separator (or nothing) so suffixes always start at a token boundary.
  if (prefix && stems.some((s) => s.length > prefix.length && !/[-_./]/.test(s[prefix.length] ?? ''))) {
    const lastSep = Math.max(prefix.lastIndexOf('-'), prefix.lastIndexOf('_'), prefix.lastIndexOf('.'), prefix.lastIndexOf('/'))
    prefix = lastSep >= 0 ? prefix.slice(0, lastSep + 1) : ''
  }
  return prefix
}

/** The label one `.litertlm` file gets in the variant picker: the file's distinguishing
 *  suffix after the stem prefix all the repo's bundles share ('gemma-4-E2B-it-gpu'
 *  beside 'gemma-4-E2B-it' → 'GPU'; 'Qwen3-0.6B.mediatek.mt6993' → 'Mediatek MT6993'),
 *  titled the way quant labels read. Stems keep their repo-relative DIRECTORY, so bundles
 *  that share a basename across subfolders ('gpu/model.litertlm' vs 'web/model.litertlm')
 *  label apart ('GPU Model' / 'WEB Model') instead of both reading 'Default'; for the
 *  all-root layout litert-community actually ships, the directory is empty and the label
 *  is exactly the basename suffix it always was. The file that IS the shared stem gets
 *  'Default'.
 *  Labels are derived from the file set AS IT STANDS and are display-only — a repo adding
 *  a file can shift them (a new bare bundle turns 'GPU' into 'Default') — so nothing may
 *  persist them; downloads and provenance key off `name`, never off the label. */
function litertlmVariantLabel(prefix: string, stem: string): string {
  const suffix = stem.length > prefix.length ? stem.slice(prefix.length).replace(/^[-_./ ]+/, '') : ''
  // Acronyms and letter+digit compounds read uppercase whole — 'gpu'/'web' → 'GPU'/'WEB'
  // like quant labels write Q4, FP16, INT4, and SoC ids write MT6989/SM8750 (an 'int4'
  // next to a 'q4' must not read 'Int4' vs 'Q4'); pure words title-case
  // ('Google Tensor G5', 'Mediatek', not 'GOOGLE' or 'mediatek').
  const label = suffix
    .split(/[-_./ ]+/)
    .filter(Boolean)
    .map((tok) =>
      tok.length <= 3 || (/[a-z]/i.test(tok) && /\d/.test(tok))
        ? tok.toUpperCase()
        : tok[0].toUpperCase() + tok.slice(1),
    )
    .join(' ')
    .trim()
  return label || 'Default'
}

function sizeOf(e: RawTreeEntry): number {
  return e.lfs?.size ?? e.size ?? 0
}

function base(p: string): string {
  const i = p.lastIndexOf('/')
  return i >= 0 ? p.slice(i + 1) : p
}

/** Repo-relative directory of a path (POSIX '/' — HF tree paths are always '/'-joined);
 *  '' for a root-level file. */
function dirOf(p: string): string {
  const i = p.lastIndexOf('/')
  return i >= 0 ? p.slice(0, i) : ''
}
