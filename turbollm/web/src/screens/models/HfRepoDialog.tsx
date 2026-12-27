// HF repo detail dialog (spec 10 §3–4). Given a repo id, fetch the file list +
// gated/license metadata, present a single-select quant dropdown (each option:
// quant · size · fit dot · "Downloaded" tag), a live VRAM verdict line, and a
// primary action that is "Download" (enqueue) for a remote quant or "Load" for a
// quant already in the local library. Safetensors repos (MLX / vLLM) download as a
// directory; .litertlm repos (LiteRT-LM) reuse the picker as a VARIANT picker —
// one self-contained bundle per row (variant · precision · size, no fit signal
// and no auto-pick: the hardware target is the user's call). Gated repos with no
// token show guidance and disable downloading.
//
// The actual content is `HfRepoContent` — Sheet-free, so DiscoverTab's split-pane
// layout can render it inline as the permanent right column. `HfRepoDialog` just
// wraps it in the Sheet chrome for the one other call site (ModelsScreen's Library
// tab "View HF page" hand-off), which has no split-pane of its own.

import { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import { ChevronDown, Download, ExternalLink, Lock, Zap } from 'lucide-react'
import { ApiError, track } from '../../lib/api'
import { useModelLoader } from '../../lib/model-loader'
import { useDownloadMutations, useHfRepo, useSettings, useStatus, useSysInfo } from '../../lib/queries'
import { useLinks, useRemoteDownloadActions } from '../../lib/link-queries'
import { DownloadTargetMenu } from '../../components/fleet'
import { describeRemoteFailure } from '../../lib/remote-failure'
import type { FitVerdict, HfCheckpoint, HfRepoDetail, HfRepoFile } from '../../lib/types'
import { isSpeculativeCompanion } from '../../lib/companion-file'
import { downloadSubdir } from '../../lib/download-subdir'
import { sayIfAlreadyListed } from '../../lib/download-listed'
import { fitBudgetMb, gpuBudgetMb } from '../../lib/vram'
import { requiredMb } from '../../lib/onboarding-pick'
import { isAndroidOs } from '../../lib/platform'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { CheckpointPicker } from './CheckpointPicker'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../components/ui/dropdown-menu'
import { Sheet, SheetContent } from '../../components/ui/sheet'
import { toast } from '../../components/ui/sonner'

/** Per-quant VRAM fit estimate. We only know the file size here (no GGUF block/head
 *  metadata), so this is a coarse weights-plus-overhead heuristic vs total VRAM —
 *  deliberately conservative. Unknown VRAM → 'unknown' (neutral styling, spec 10 §3). */
export function fileFit(sizeBytes: number, vramMb: number | undefined): FitVerdict {
  if (!vramMb) return 'unknown'
  const sizeMb = sizeBytes / 1e6
  // Reserve headroom for KV cache + runtime (~15% of file + 1GB baseline).
  const estMb = sizeMb * 1.15 + 1000
  const pct = estMb / vramMb
  if (pct <= 0.8) return 'fits'
  if (pct <= 0.95) return 'tight'
  return 'overflow'
}

const FIT_COLOR: Record<FitVerdict, string> = {
  fits: 'var(--ok)',
  tight: 'var(--warn)',
  overflow: 'var(--err)',
  cpu: 'var(--muted)',
  unknown: 'var(--faint)',
}

const FIT_LABEL: Record<FitVerdict, string> = {
  fits: 'Fits comfortably on your GPU.',
  tight: 'Tight fit — may slow under desktop load.',
  overflow: 'Larger than your VRAM — will spill to system RAM.',
  cpu: 'CPU-only — no GPU detected.',
  unknown: 'Fit unknown — GPU VRAM not detected.',
}

export function HfRepoDialog({
  repo,
  onClose,
  onSearch,
  preselectFile,
}: {
  repo: string | null
  onClose: () => void
  /** Fallback when the repo isn't found (e.g. an inferred id that doesn't match HF):
   *  switch to a Hugging Face search for the given term. */
  onSearch?: (term: string) => void
  /** Forwarded to HfRepoContent. */
  preselectFile?: string
}) {
  // Side panel, not a modal (spec 00 §9): pad the app shell so content resizes
  // instead of being covered, same convention as ModelDetailDialog.
  useEffect(() => {
    if (!repo) return
    document.documentElement.classList.add('tllm-config-open')
    return () => document.documentElement.classList.remove('tllm-config-open')
  }, [repo])

  return (
    <Sheet open={!!repo} onOpenChange={(o) => !o && onClose()} modal={false}>
      <SheetContent
        className="overflow-y-auto p-5"
        // Push panel, not a modal: keep it open while the user browses behind it.
        // Close is via the ✕, Esc, or the buttons below.
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <HfRepoContent repo={repo} onClose={onClose} onSearch={onSearch} preselectFile={preselectFile} />
      </SheetContent>
    </Sheet>
  )
}

/** The repo detail body: header + quant picker + VRAM verdict + gated guidance +
 *  primary action + rendered README. No Sheet/Dialog chrome of its own — usable
 *  standalone inside any container (a Sheet, per `HfRepoDialog` above, or a plain
 *  `<div>` column, per DiscoverTab's split-pane right side). */
export function HfRepoContent({
  repo,
  onClose,
  onSearch,
  preselectFile,
}: {
  repo: string | null
  onClose: () => void
  onSearch?: (term: string) => void
  /** The file to select when the repo opens (a curated Discover row names its bundle); ignored when the repo does not
   *  list it. */
  preselectFile?: string
}) {
  const detailQ = useHfRepo(repo)
  const sysQ = useSysInfo()
  const dlMut = useDownloadMutations()
  const loader = useModelLoader()
  // Host-gated and soft: no links (or a browser off-box) means the plain local button.
  const links = useLinks().data ?? []
  const remoteDl = useRemoteDownloadActions()
  const [remoteDlError, setRemoteDlError] = useState<string | null>(null)

  const statusQ = useStatus()
  // Only for `hfTokenSet` (see `blockedByGate` below). Host-gated and soft like the reads
  // above: a browser off-box that can't read settings simply reports "no token".
  const settingsQ = useSettings()
  const engineKind = statusQ.data?.engine.kind ?? ''
  const detail = detailQ.data
  const isLitertlm = !!detail?.litertlm
  // Discover has no load profile yet; use the default budget across all GPUs.
  const vramMb = gpuBudgetMb(sysQ.data?.gpus ?? [])
  const isSafetensors = !!detail?.safetensors
  const android = isAndroidOs(sysQ.data?.os ?? '')
  const [selected, setSelected] = useState<string>('')

  // Pre-select the recommended quant: largest that fits; prefer K-quants over IQ at
  // an equal size class (spec 10 §3). When NOTHING fits (e.g. a huge MoE model on modest
  // VRAM — the pool falls back to every gguf), prefer the SMALLEST file instead: sorting
  // "largest first" in that fallback used to default to the biggest/unquantized file
  // (a 1.5TB BF16 for GLM-5.2-GGUF), the least viable option, not the most. Re-runs when
  // the file list changes.
  //
  // .litertlm repos OPT OUT of the auto-pick: the heuristic estimates GPU VRAM fit from a
  // GGUF's file size, but LiteRT-LM often runs on CPU and a bundle embeds its encoders, so
  // "largest that fits" can land on a Web or SoC-specific build that has nothing to do
  // with this machine's GPU (a small GPU would auto-pick the web bundle). The variant is
  // a hardware choice only the user can make — the picker starts empty instead, and the
  // selection is RESET when a different repo opens so a stale name can never carry over —
  // and ONLY then: `detail` gets a fresh reference on every verifying poll (1.5s) and every
  // window-focus refetch, so resetting on each run would clear a variant the user already
  // picked (e.g. once starting a download flips the badges). `lastRepo` tracks which repo
  // the current selection belongs to; it is updated for every repo, GGUF ones included, so
  // returning to a bundle repo after a GGUF one still resets.
  //
  // The same fresh-reference problem applies to a GGUF quant the user picked: `userPicked`
  // keeps it (while it's still listed) instead of snapping back to the auto-pick when the
  // verifying poll settles or the repo refetches. Until the user picks, the auto-pick keeps
  // re-running — e.g. once the GPU's VRAM is known.
  const lastRepo = useRef<string | null>(null)
  const userPicked = useRef(false)
  const pickQuant = (name: string) => {
    userPicked.current = true
    setSelected(name)
  }
  useEffect(() => {
    if (!detail) return
    const repoChanged = lastRepo.current !== detail.repo
    lastRepo.current = detail.repo
    if (repoChanged) userPicked.current = false
    const ggufs = detail.files.filter((f) => !f.mmproj)
    if (ggufs.length === 0) return
    // A curated row's file is the user's pick made one screen earlier, so it holds like one made here.
    if (repoChanged && preselectFile && ggufs.some((f) => f.name === preselectFile)) {
      userPicked.current = true
      setSelected(preselectFile)
      return
    }
    if (isLitertlm) {
      // Still never a pick by size: on a phone, only the one bundle any device runs, when it is the only one (ADR-462).
      if (repoChanged) setSelected((android && soleAnyDeviceBundle(ggufs)) || '')
      return
    }
    const chatModels = ggufs.filter((f) => !isSpeculativeCompanion(f.name))
    const fits = chatModels.filter((f) => fileFit(f.sizeBytes, vramMb) === 'fits')
    const pool = fits.length > 0 ? fits : chatModels
    const sizeDir = fits.length > 0 ? 1 : -1
    // Undefined in a repo that holds only companions: nothing is selected until the user picks one.
    const best: HfRepoFile | undefined = [...pool].sort((a, b) => {
      if (b.sizeBytes !== a.sizeBytes) return (b.sizeBytes - a.sizeBytes) * sizeDir
      const aK = /q\d_k/i.test(a.quant) ? 0 : 1
      const bK = /q\d_k/i.test(b.quant) ? 0 : 1
      return aK - bK
    })[0]
    setSelected((cur) => (userPicked.current && ggufs.some((f) => f.name === cur) ? cur : (best?.name ?? '')))
  }, [detail, vramMb, isLitertlm, android, preselectFile])

  // Quant options sorted by size (smallest → largest) so the listing reads in a
  // sensible progression instead of alphabetically by filename. Holds GGUF quants or
  // .litertlm variants — both single-file models, rendered by the same picker.
  const ggufFiles = useMemo(
    () => (detail ? detail.files.filter((f) => !f.mmproj).sort((a, b) => a.sizeBytes - b.sizeBytes) : []),
    [detail],
  )
  const selectedFile = ggufFiles.find((f) => f.name === selected) ?? null
  const selectedIsLocal = !!selectedFile?.downloaded
  // A phone-memory verdict for a bundle, the one onboarding uses; a desktop gets none, as before.
  const phoneBudgetMb = android && sysQ.data ? fitBudgetMb(sysQ.data) : 0

  const fit = selectedFile ? fileFit(selectedFile.sizeBytes, vramMb) : 'unknown'
  const gated = detail?.gated ?? false
  // Gated repos require BOTH halves: the license accepted on huggingface.co AND an HF
  // token in Settings → Models (spec 10 §4; catalog spec "pass-through to HF auth, never
  // circumvent"). Only the token half is knowable here — `/settings` reports `hfTokenSet`
  // — and it is the half that makes the attempt pointless, so that alone decides whether
  // the button is blocked. WITH a token we let the request through and leave the verdict
  // to the download path, which is authoritative and already types both refusals
  // (401 `hf_unauthorized` / 403 `hf_gated`, surfaced on the download row). Blocking every
  // gated repo regardless of token stranded users who had one configured (issue #198).
  const hfTokenSet = settingsQ.query.data?.hfTokenSet ?? false
  const blockedByGate = gated && !hfTokenSet

  const enqueueError = dlMut.enqueue.error instanceof ApiError ? dlMut.enqueue.error.message : null

  /** Start the selected file downloading on a LINKED machine.
   *
   *  The host owns the queue, the concurrency cap and the repo/filename validation, so this
   *  only asks — and a refusal comes back typed, rendered through the same
   *  `describeRemoteFailure` taxonomy every other remote control uses rather than as a bare
   *  message. */
  const onDownloadTo = (linkId: string) => {
    if (!detail || !selectedFile) return
    const machine = links.find((l) => l.id === linkId)?.name ?? 'that machine'
    setRemoteDlError(null)
    remoteDl.start.mutate(
      {
        linkId,
        repo: detail.repo,
        rfilename: selectedFile.name,
        size: selectedFile.sizeBytes,
        ...(selectedFile.sha256 ? { sha256: selectedFile.sha256 } : {}),
      },
      {
        onSuccess: () => { toast.success(`Downloading ${selectedFile.name} on ${machine}`) },
        // No version-skew special case: an older host (still on the .gguf-only guard) refuses a
        // .litertlm with invalid_request, but the peer proxy (link-admin-routes remoteFailure)
        // relays only a 400's STATUS and CODE and replaces its message, so this UI cannot tell
        // that refusal from any other invalid_request — it reads as the generic failure.
        onError: (e) => setRemoteDlError(describeRemoteFailure(e, machine).message),
      },
    )
  }

  const onDownload = () => {
    if (!detail || !selectedFile) return
    dlMut.enqueue.mutate(
      { repo: detail.repo, rfilename: selectedFile.name, size: selectedFile.sizeBytes, sha256: selectedFile.sha256 },
      {
        // Stays open (both the Sheet and DiscoverTab's split-pane are "push panel, keep
        // it open while browsing" per this file's own convention above) — closing here
        // used to kick the user out of DiscoverTab's permanent detail pane on every
        // download, and out of the Sheet before they could pick another quant to queue.
        // A quant already in the download list queued nothing new: say so (a paused one has
        // just been resumed by the mutation) rather than "Downloading" as if it had started.
        onSuccess: (out) => {
          if (out.downloads.length === 0 && out.existing.length > 0) sayIfAlreadyListed(out)
          else toast.success(`Downloading ${selectedFile.name}`)
        },
      },
    )
  }

  /** `repoName` names the model's own top-level folder; each file's OWN subdir underneath it
   *  is computed per file (`downloadSubdir`) from its repo-relative path, so a repo whose files
   *  span more than one directory (a Jev checkpoint's own folder, or Laya's nested
   *  encoder/tokenizer/multilingual layout) keeps that structure instead of every file
   *  flattening to `<repoName>/<basename>` and colliding. `toastLabel` is what the user reads —
   *  `repoName` for a whole-repo download, or the picked checkpoint's own folder. */
  const queueInto = async (repoName: string, files: HfRepoFile[], toastLabel: string) => {
    if (!detail) return
    // Wait for every request to settle: the daemon refuses files one by one (insufficient_disk
    // on the big shards only, no_model_dir on all of them), and neither body renders the
    // mutation's error — reporting success up front hid every refusal behind a closed panel
    // and left an incomplete model folder. `mutateAsync`, because `mutate()`'s own callbacks
    // only fire for the last of several concurrent calls.
    //
    // Every request carries the whole folder (`folder`), each file by where its own request puts
    // it and its size: the daemon checked free disk against each file's own size, so three 18 GB
    // shards on a disk with 30 GB free were all queued, with "Queued 3 files", for a folder that
    // could never finish. Checked against the total of its files not already downloading, as a
    // split GGUF's shards are, a folder that does not fit has none of its files queued and every
    // request comes back insufficient_disk. By file, not by the folder's path: a root
    // checkpoint's own files sit next to every nested checkpoint's folder.
    const placed = files.map((f) => ({ f, subdir: downloadSubdir(repoName, f.name) }))
    const folder = { files: placed.map(({ f, subdir }) => ({ path: `${subdir}/${f.name.slice(f.name.lastIndexOf('/') + 1)}`, size: f.sizeBytes })) }
    const results = await Promise.allSettled(
      placed.map(({ f, subdir }) =>
        dlMut.enqueue.mutateAsync({ repo: detail.repo, rfilename: f.name, size: f.sizeBytes, sha256: f.sha256, subdir, folder }),
      ),
    )
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (failed.length > 0) {
      const reason: unknown = failed[0].reason
      toast.error(
        `${failed.length} of ${files.length} files could not be queued for ${toastLabel}: ${reason instanceof Error ? reason.message : String(reason)}`,
      )
      return
    }
    toast.success(`Queued ${files.length} files for ${toastLabel}`)
    onClose()
  }

  // Safetensors repos (MLX / vLLM / Laya) download all component files into a subdirectory.
  const onDownloadSafetensors = () => {
    if (!detail?.safetensors || !detail.files.length) return
    const repoName = detail.repo.split('/').pop() ?? detail.repo
    void queueInto(repoName, detail.files, repoName)
  }

  /** One checkpoint folder lands in its own subdirectory; a root checkpoint keeps today's
   *  plain repo folder, so a single-checkpoint repo downloads exactly where it always did. */
  const onDownloadCheckpoint = (cp: HfCheckpoint) => {
    if (!detail) return
    const repoName = detail.repo.split('/').pop() ?? detail.repo
    void queueInto(repoName, cp.files, cp.dir ? `${repoName}/${cp.dir}` : repoName)
  }

  const onLoad = () => {
    const key = selectedFile?.localKey
    if (!key) return
    loader.requestLoad(
      { key, name: selectedFile?.name ?? '' },
      {
        onSuccess: () => {
          toast.success(`Loading ${selectedFile?.quant ?? 'model'}`)
          onClose()
        },
      },
    )
  }

  const onLoadCheckpoint = (cp: HfCheckpoint) => {
    if (!cp.localKey) return
    loader.requestLoad(
      { key: cp.localKey, name: cp.name, jev: cp.jev },
      {
        onSuccess: () => {
          toast.success(`Loading ${cp.name}`)
          onClose()
        },
      },
    )
  }

  return (
    <>
      {/* Plain elements, not Sheet's Title/Description (Radix Dialog primitives tied to
          a Dialog.Root context) — this content renders both inside a Sheet (HfRepoDialog)
          and bare, with no dialog ancestor at all (DiscoverTab's split-pane right column). */}
      <div className="mb-4 flex flex-col gap-1">
        <h2 className="flex items-center gap-1.5 pr-6 text-[16px] font-semibold tracking-[-0.01em] text-ink">
          {gated && <Lock size={14} className="shrink-0" style={{ color: 'var(--warn)' }} />}
          <span className="truncate">{repo}</span>
        </h2>
        <p className="text-[13px] text-muted">
          {detail
            ? `${detail.downloads.toLocaleString()} downloads · ${detail.likes.toLocaleString()} likes${detail.license ? ` · ${detail.license}` : ''}`
            : 'Loading repo…'}
        </p>
      </div>

      {detailQ.isLoading ? (
        <div className="py-10 text-center text-[13px] text-muted">Loading repo…</div>
      ) : detailQ.isError ? (
        <UnreachableOrError
          error={detailQ.error}
          onRetry={() => detailQ.refetch()}
          onSearch={onSearch ? () => onSearch(repoSearchTerm(repo)) : undefined}
        />
      ) : isSafetensors ? (
        <SafetensorsBody
          detail={detail}
          vramMb={vramMb}
          engineKind={engineKind}
          hfTokenSet={hfTokenSet}
          blockedByGate={blockedByGate}
          enqueuePending={dlMut.enqueue.isPending}
          onDownloadRepo={onDownloadSafetensors}
          onDownloadCheckpoint={onDownloadCheckpoint}
          onLoadCheckpoint={onLoadCheckpoint}
        />
      ) : !detail || ggufFiles.length === 0 ? (
        <div className="py-10 text-center text-[13px] text-muted">No downloadable model files found in this repo.</div>
      ) : (
        <div className="flex flex-col gap-4">
          {/* What a .litertlm repo is, before the variant picker — same shape as the
              safetensors body's explainer: a user landing here from a search has no
              reason to know what a bundle is or which engine runs it. */}
          {isLitertlm && (
            <div className="rounded-md border border-border bg-panel-2 px-3 py-2.5 text-[12px] text-muted">
              LiteRT-LM model — each file is one self-contained bundle (weights + tokenizer) that
              runs on the LiteRT-LM engine.{' '}
              {android
                ? 'Bundles for other hardware are folded away. Use the one listed first unless you know you need another.'
                : 'Pick the variant matching your hardware (GPU, browser, or a specific device).'}
            </div>
          )}

          {/* Quant / variant selector */}
          <div className="flex flex-col gap-1.5">
            <label className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
              {isLitertlm ? 'Variant' : 'Quant'}
              {detail.verifying && (
                <span className="text-[11px] font-normal text-faint">· checking your library…</span>
              )}
            </label>
            <QuantDropdown files={ggufFiles} selected={selected} onSelect={pickQuant} vramMb={vramMb} />
          </div>

          {selectedFile && isLitertlm && phoneBudgetMb > 0 && (
            <p className="text-[12px] text-muted">{phoneFitLine(selectedFile.sizeBytes, phoneBudgetMb)}</p>
          )}

          {/* VRAM verdict line — a GGUF signal only: it estimates from the file size, and a
              .litertlm bundle (encoders embedded, often CPU-bound under LiteRT-LM) would make
              the dot and the sentence misleading. The picker's size column carries the file
              size for bundles; nothing about VRAM is claimed. */}
          {selectedFile && !isLitertlm && (
            <div className="flex items-center gap-2 rounded-md border border-border bg-panel-2 px-3 py-2.5 text-[12px]">
              <FitDot fit={fit} size={10} />
              <span className="text-muted">
                {FIT_LABEL[fit]}
                {vramMb ? ` (${(selectedFile.sizeBytes / 1e9).toFixed(1)} GB file · ${(vramMb / 1024).toFixed(0)} GB VRAM)` : ''}
              </span>
            </div>
          )}

          {/* Gated guidance */}
          {gated && <GatedNotice repo={detail.repo} hfTokenSet={hfTokenSet} />}

          {enqueueError && <p className="text-[12px]" style={{ color: 'var(--err)' }}>{enqueueError}</p>}
          {remoteDlError && <p className="text-[12px]" style={{ color: 'var(--err)' }}>{remoteDlError}</p>}

          {/* Primary action */}
          <div className="flex items-center gap-2">
            {selectedIsLocal && selectedFile?.localKey ? (
              <Button className="flex-1" onClick={() => { track('models', 'load_hf_quant'); onLoad() }} disabled={loader.isPending}>
                <Zap size={14} />
                Load
              </Button>
            ) : links.length === 0 ? (
              <Button
                className="flex-1"
                onClick={() => { track('models', 'download_hf_quant'); onDownload() }}
                disabled={blockedByGate || dlMut.enqueue.isPending || !selectedFile}
              >
                <Download size={14} />
                {dlMut.enqueue.isPending ? 'Adding…' : selectedIsLocal ? 'Re-download' : 'Download'}
              </Button>
            ) : (
              // With links, the target becomes a choice — the file is on Hugging Face, not
              // on any machine yet, so WHICH machine fetches it is the actual question.
              <DownloadTargetMenu
                links={links}
                busy={dlMut.enqueue.isPending || remoteDl.start.isPending}
                disabled={blockedByGate || !selectedFile}
                label={
                  dlMut.enqueue.isPending || remoteDl.start.isPending
                    ? 'Adding…'
                    : selectedIsLocal ? 'Re-download' : 'Download'
                }
                onPick={(linkId) => {
                  track('models', linkId ? 'download_hf_quant_remote' : 'download_hf_quant')
                  if (linkId) onDownloadTo(linkId)
                  else onDownload()
                }}
              />
            )}
          </div>

          {/* README — rendered markdown, not raw text */}
          {detail.card && (
            <div className="flex flex-col gap-1.5">
              <p className="text-[11px] font-medium uppercase tracking-wide text-faint">README</p>
              <div className="rounded-md border border-border bg-panel-2 px-3 py-2.5">
                <ModelCard text={detail.card} />
              </div>
            </div>
          )}
        </div>
      )}
    </>
  )
}

/** A bundle built for hardware this device is not (the daemon's `runsHere`); unknown counts as runnable. */
function builtElsewhere(f: HfRepoFile): boolean {
  return f.runsHere === false
}

/** The one bundle any device runs, when the repo lists exactly one that runs here: choosing it is no hardware guess. */
function soleAnyDeviceBundle(files: HfRepoFile[]): string | undefined {
  const anyDevice = files.filter((f) => f.runsHere && f.target?.kind === 'any')
  return anyDevice.length === 1 ? anyDevice[0].name : undefined
}

function phoneFitLine(sizeBytes: number, budgetMb: number): string {
  const free = `about ${(budgetMb / 1024).toFixed(1)} GB free for a model`
  return requiredMb(sizeBytes) <= budgetMb ? `Fits in this phone's memory (${free}).` : `Larger than this phone's free memory (${free}).`
}

/** A small colored dot indicating VRAM fit — green/yellow/red (fits/tight/overflow),
 *  neutral otherwise. Used both standalone (VRAM verdict line) and inside the quant
 *  dropdown so every option's fit is visible without opening it further. */
export function FitDot({ fit, size = 8 }: { fit: FitVerdict; size?: number }) {
  return (
    <span
      className="shrink-0 rounded-full"
      style={{ width: size, height: size, background: FIT_COLOR[fit] }}
      title={FIT_LABEL[fit]}
    />
  )
}

/** Quant picker replacing a native `<select>`: a native `<option>` can't render a
 *  colored dot, and the fit signal (green/yellow/red) is the whole point here — so
 *  this is a real listbox (Radix DropdownMenu) instead. For `.litertlm` bundles the fit
 *  dot is skipped: it estimates GPU VRAM from file size, and a bundle (encoders embedded,
 *  often CPU-bound) would make it noise — the row reads variant · precision · size. */
function QuantDropdown({
  files,
  selected,
  onSelect,
  vramMb,
}: {
  files: HfRepoFile[]
  selected: string
  onSelect: (name: string) => void
  vramMb: number | undefined
}) {
  const selectedFile = files.find((f) => f.name === selected) ?? null
  // Bundles this device runs come first (ADR-462); the rest are folded below them.
  const [showBuiltElsewhere, setShowBuiltElsewhere] = useState(false)
  const runnable = files.filter((f) => !builtElsewhere(f))
  const elsewhere = files.filter(builtElsewhere)
  const item = (f: HfRepoFile) => <QuantItem key={f.name} file={f} vramMb={vramMb} onSelect={onSelect} />
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex w-full items-center justify-between gap-2 rounded-md border border-border bg-bg px-2.5 py-2 text-left text-[13px] text-ink outline-none transition-colors hover:bg-panel-2"
      >
        {selectedFile ? (
          <span className="flex min-w-0 items-center gap-2">
            {!selectedFile.litertlm && <FitDot fit={fileFit(selectedFile.sizeBytes, vramMb)} />}
            <span className="truncate">
              {pickerLabel(selectedFile)} · {fmtSize(selectedFile.sizeBytes)}
              {selectedFile.parts > 1 ? ` · ${selectedFile.parts} parts` : ''}
              {selectedFile.downloaded ? ' · Downloaded' : ''}
            </span>
            <CompanionNote file={selectedFile} />
          </span>
        ) : (
          <span className="text-faint">{files.some((f) => f.litertlm) ? 'Select a variant…' : 'Select a quant…'}</span>
        )}
        <ChevronDown size={14} className="shrink-0 text-faint" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-72 w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto"
      >
        {runnable.map(item)}
        {/* Folded, never removed (ADR-402): each stays one tap away. */}
        {elsewhere.length > 0 && (
          <DropdownMenuItem
            onSelect={(e) => {
              e.preventDefault()
              setShowBuiltElsewhere((shown) => !shown)
            }}
            className="gap-2 text-muted"
          >
            <ChevronDown size={14} className={`shrink-0 transition-transform ${showBuiltElsewhere ? '' : '-rotate-90'}`} />
            Built for other hardware ({elsewhere.length})
          </DropdownMenuItem>
        )}
        {showBuiltElsewhere && elsewhere.map(item)}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function QuantItem({ file: f, vramMb, onSelect }: { file: HfRepoFile; vramMb: number | undefined; onSelect: (name: string) => void }) {
  return (
    <DropdownMenuItem onSelect={() => { track('models', 'select_hf_quant'); onSelect(f.name) }} className="justify-between gap-2">
      <span className="flex min-w-0 items-center gap-2">
        {!f.litertlm && <FitDot fit={fileFit(f.sizeBytes, vramMb)} />}
        <span className="truncate">
          {pickerLabel(f)} · {fmtSize(f.sizeBytes)}
          {f.parts > 1 ? ` · ${f.parts} parts` : ''}
        </span>
        <CompanionNote file={f} />
      </span>
      {f.downloaded && (
        <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium" style={{ color: 'var(--ok)', background: 'color-mix(in srgb, var(--ok) 15%, transparent)' }}>
          Downloaded
        </span>
      )}
    </DropdownMenuItem>
  )
}

/** Says that a speculative-decoding companion cannot chat on its own; nothing for any other file. */
function CompanionNote({ file }: { file: HfRepoFile }) {
  if (file.litertlm || !isSpeculativeCompanion(file.name)) return null
  return <span className="shrink-0 text-[11px] text-faint">Not a chat model</span>
}

/** How one row of the picker reads: a GGUF by its quant, a `.litertlm` bundle by its
 *  hardware variant with the precision appended when the name states one (and the variant
 *  doesn't already say it) — 'Mediatek MT6989 · Q4 · 1.0 GB', never 'MT6989 · MT6989'. */
function pickerLabel(f: HfRepoFile): string {
  if (!f.litertlm) return f.quant
  const quant = f.quant !== '?' && f.quant.toLowerCase() !== (f.variant ?? '').toLowerCase() ? f.quant : null
  return quant ? `${f.variant ?? ''} · ${quant}` : (f.variant ?? f.quant)
}

/** Rendered model card (README). A deliberately plain markdown renderer — no
 *  streaming/artifact handling (that's chat-specific, MessageBubble's Markdown) —
 *  just GFM + safe external links + basic table/code styling for a static preview. */
// Model cards frequently wrap layout (logo rows, badge banners) in raw HTML — react-
// markdown escapes raw HTML as literal text by default (a safe default, since a README
// is untrusted content from an arbitrary HF author). `rehype-raw` parses it into real
// nodes; `rehype-sanitize` then strips anything dangerous (script/iframe/on*handlers/
// javascript: links, etc.) using the same default schema GitHub's own README rendering
// sanitizes with. `style` is added to that schema so it survives sanitize at all, but
// (unlike GitHub, which strips `style` outright) an UNFILTERED style value would let an
// untrusted author inject `position:fixed` clickjacking overlays or `background:url()`
// tracking beacons — so `rehypeSafeStyle` below runs straight after sanitize and narrows
// whatever style text survives down to a safe, layout-only property allowlist.
const CARD_SANITIZE_SCHEMA = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    '*': [...(defaultSchema.attributes?.['*'] ?? []), 'style'],
  },
}

/** CSS properties safe to keep in a `style` attribute after sanitize — layout-only, no
 *  positioning/paint/network surface. Runs on the raw string (hast keeps `style` as a
 *  string, not parsed) so no new CSS-parser dependency is needed. */
const SAFE_STYLE_PROPS = new Set([
  'display', 'flex', 'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis',
  'align-items', 'align-content', 'align-self', 'justify-content', 'justify-items',
  'gap', 'row-gap', 'column-gap',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'text-align', 'vertical-align', 'white-space',
  'width', 'max-width', 'min-width', 'height', 'max-height', 'min-height',
  'border-radius',
])

/** Rehype plugin: filters every element's `style` attribute down to {@link SAFE_STYLE_PROPS},
 *  dropping any declaration not on the allowlist (position, background*, content, etc.).
 *  Runs AFTER rehype-sanitize in the pipeline — sanitize only allowlists the `style`
 *  *attribute* (tag/attribute-level), it has no notion of individual CSS properties, so
 *  this is the thing that actually keeps an untrusted style value safe. No unist-util-visit
 *  dependency — hast trees are small enough here for a plain recursive walk. */
function rehypeSafeStyle() {
  return (tree: { type: string; properties?: Record<string, unknown>; children?: unknown[] }) => {
    const walk = (node: typeof tree) => {
      if (node.type === 'element' && typeof node.properties?.style === 'string') {
        const filtered = node.properties.style
          .split(';')
          .map((decl) => decl.trim())
          .filter(Boolean)
          .filter((decl) => SAFE_STYLE_PROPS.has(decl.split(':')[0]?.trim().toLowerCase() ?? ''))
          .join('; ')
        if (filtered) node.properties.style = filtered
        else delete node.properties.style
      }
      for (const child of node.children ?? []) walk(child as typeof tree)
    }
    walk(tree)
  }
}

function ModelCard({ text }: { text: string }) {
  return (
    // Text set close to normal reading size (not the app's usual compact 12px UI text):
    // these images carry ABSOLUTE pixel dimensions the author set assuming a normal
    // article context (HF's own model page — a wide column at ~16px body text), so
    // shrinking just the text while leaving images at their authored size is what made
    // images look oversized. Scaling the text back up (rather than capping images down)
    // keeps the proportions the author actually intended; `max-w-full` on images still
    // shrinks them if the panel itself is narrower than an image, same as any embedded
    // external content.
    <div className="flex flex-col gap-2 text-[14px] leading-relaxed text-muted [&_h1]:mt-1 [&_h2]:mt-3 [&_h3]:mt-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, [rehypeSanitize, CARD_SANITIZE_SCHEMA], rehypeSafeStyle]}
        components={{
          a: ({ children, href }) => (
            <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">{children}</a>
          ),
          img: ({ src, alt, width, height }) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={typeof src === 'string' ? src : undefined}
              alt={alt ?? ''}
              width={width}
              height={height}
              className="max-w-full rounded-md"
            />
          ),
          h1: ({ children }) => <h3 className="text-[16px] font-semibold text-ink">{children}</h3>,
          h2: ({ children }) => <h4 className="text-[15px] font-semibold text-ink">{children}</h4>,
          h3: ({ children }) => <h5 className="text-[14px] font-semibold text-ink">{children}</h5>,
          code: ({ className, children }) =>
            className ? (
              <code className="block overflow-x-auto rounded bg-bg p-2 font-mono text-[13px] leading-relaxed">{children}</code>
            ) : (
              <code className="break-all rounded bg-bg px-1 py-0.5 font-mono text-[13px]">{children}</code>
            ),
          table: ({ children }) => <div className="my-1 overflow-x-auto"><table className="w-full border-collapse text-[13.5px]">{children}</table></div>,
          th: ({ children }) => <th className="border border-border bg-bg px-2 py-1 text-left font-semibold text-ink">{children}</th>,
          td: ({ children }) => <td className="border border-border px-2 py-1">{children}</td>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}

/** The gated-repo notice, shared by the GGUF and safetensors bodies. Gating has two
 *  halves — license accepted on HF, token configured here — so the copy says which one
 *  is still on the user. With a token set the download is allowed to run (the failure,
 *  if the license was never accepted, comes back typed from the download path); without
 *  one there is nothing to try, so the button beside this notice is disabled. */
function GatedNotice({ repo, hfTokenSet }: { repo: string; hfTokenSet: boolean }) {
  const hfLink = (
    <a href={`https://huggingface.co/${repo}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 underline" style={{ color: 'var(--accent)' }}>
      huggingface.co <ExternalLink size={11} />
    </a>
  )
  return (
    <div className="rounded-md border px-3 py-2.5 text-[12px]" style={{ borderColor: 'var(--warn)', background: 'color-mix(in srgb, var(--warn) 10%, transparent)' }}>
      <p className="text-ink">This is a gated model.</p>
      {hfTokenSet ? (
        <p className="mt-1 text-muted">
          Your Hugging Face token will be used. Accept the license on {hfLink} with that same
          account first — the download fails otherwise.
        </p>
      ) : (
        <p className="mt-1 text-muted">
          Accept the license on {hfLink}, then add a Hugging Face token in Settings → Models.
        </p>
      )}
    </div>
  )
}

type SafetensorsBodyProps = {
  detail: HfRepoDetail
  vramMb: number | undefined
  engineKind: string
  hfTokenSet: boolean
  blockedByGate: boolean
  enqueuePending: boolean
  onDownloadRepo: () => void
  onDownloadCheckpoint: (cp: HfCheckpoint) => void
  onLoadCheckpoint: (cp: HfCheckpoint) => void
}

/** Safetensors repos, split by how many model folders the daemon found (ADR-434 (h)).
 *  No list at all means a daemon too old to look for them — that still downloads the root. */
function SafetensorsBody(props: SafetensorsBodyProps) {
  const checkpoints = props.detail.checkpoints
  if (!checkpoints) return <WholeRepoBody {...props} />
  if (checkpoints.length === 0) return <NoCheckpointNotice />
  if (checkpoints.length === 1) return <OneCheckpointBody checkpoint={checkpoints[0]} {...props} />
  return (
    <CheckpointPicker
      repo={props.detail.repo}
      checkpoints={checkpoints}
      vramMb={props.vramMb}
      blockedByGate={props.blockedByGate}
      enqueuePending={props.enqueuePending}
      onDownload={props.onDownloadCheckpoint}
      onLoad={props.onLoadCheckpoint}
    />
  )
}

function WholeRepoBody(props: SafetensorsBodyProps) {
  return (
    <MlxRepoBody
      detail={props.detail}
      vramMb={props.vramMb}
      engineKind={props.engineKind}
      hfTokenSet={props.hfTokenSet}
      blockedByGate={props.blockedByGate}
      onDownload={props.onDownloadRepo}
      isPending={props.enqueuePending}
    />
  )
}

/** The repo IS the model, so it reads exactly as it did before checkpoints existed — only a
 *  nested folder swaps in its own file list and its own download target. */
function OneCheckpointBody({ checkpoint, ...props }: SafetensorsBodyProps & { checkpoint: HfCheckpoint }) {
  const nested = checkpoint.dir !== ''
  return (
    <>
      <CheckpointTags checkpoint={checkpoint} />
      <MlxRepoBody
        detail={nested ? { ...props.detail, files: checkpoint.files } : props.detail}
        vramMb={props.vramMb}
        engineKind={props.engineKind}
        hfTokenSet={props.hfTokenSet}
        blockedByGate={props.blockedByGate}
        onDownload={nested ? () => props.onDownloadCheckpoint(checkpoint) : props.onDownloadRepo}
        isPending={props.enqueuePending}
      />
    </>
  )
}

function CheckpointTags({ checkpoint }: { checkpoint: HfCheckpoint }) {
  if (!checkpoint.jev) return null
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <Badge variant="accent">Text classification</Badge>
      {!checkpoint.jev.verified && <Badge>Not verified</Badge>}
    </div>
  )
}

function NoCheckpointNotice() {
  return (
    <div className="py-10 text-center text-[13px] text-muted">
      No model checkpoint in this repo — it has weight files, but no folder with a config.json next to them.
    </div>
  )
}

/** Body shown for safetensors repos (MLX / vLLM) — no quant selection, whole-directory download. */
function MlxRepoBody({
  detail,
  vramMb,
  engineKind,
  hfTokenSet,
  blockedByGate,
  onDownload,
  isPending,
}: {
  detail: { repo: string; files: { sizeBytes: number }[]; gated: boolean; laya?: boolean }
  vramMb: number | undefined
  engineKind: string
  hfTokenSet: boolean
  blockedByGate: boolean
  onDownload: () => void
  isPending: boolean
}) {
  const totalBytes = detail.files.reduce((s, f) => s + f.sizeBytes, 0)
  const fit = fileFit(totalBytes, vramMb)
  const isMlxFamily = engineKind === 'mlx' || engineKind === 'rapid-mlx' || engineKind === 'mlx-vlm'
  // Laya (huggingface.co/convaiinnovations/laya) always loads on its own 'laya' engine, never
  // whatever engine is currently active — so this branch is checked before `engineKind` at all.
  const description = detail.laya
    ? 'Text classification model — runs on the Laya engine (any OS, CPU or GPU). Downloads the English and multilingual checkpoints as one folder.'
    : isMlxFamily
      ? 'MLX model — runs on Apple Silicon via MLX. Downloads as a directory of safetensors weights.'
      : engineKind === 'vllm'
        ? 'HuggingFace model — runs via vLLM. Downloads as a directory of safetensors weights.'
        : 'Safetensors model — downloads as a directory of weight files.'
  const btnLabel = detail.laya ? 'Download Laya model' : isMlxFamily ? 'Download MLX model' : 'Download model'
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-md border border-border bg-panel-2 px-3 py-2.5 text-[12px] text-muted">
        {description}
      </div>

      <div className="flex items-center gap-2 rounded-md border border-border bg-panel-2 px-3 py-2.5 text-[12px]">
        <FitDot fit={fit} size={10} />
        <span className="text-muted">
          {FIT_LABEL[fit]}
          {vramMb ? ` (${(totalBytes / 1e9).toFixed(1)} GB total · ${(vramMb / 1024).toFixed(0)} GB VRAM)` : `${(totalBytes / 1e9).toFixed(1)} GB total`}
        </span>
      </div>

      {/* Same gated rule as the GGUF body — a safetensors repo used to be blocked with no
          explanation at all, since the notice only ever rendered on the GGUF side. */}
      {detail.gated && <GatedNotice repo={detail.repo} hfTokenSet={hfTokenSet} />}

      <Button className="w-full" onClick={() => { track('models', 'download_hf_model'); onDownload() }} disabled={blockedByGate || isPending}>
        <Download size={14} />
        {isPending ? 'Queuing…' : btnLabel}
      </Button>
    </div>
  )
}

/** Distinct copy per failure mode: a genuinely unreachable HF gets the offline line;
 *  a not-found repo (commonly an inferred id whose folder name doesn't match HF)
 *  explains that and offers a search instead of a dead-end Retry. */
function UnreachableOrError({ error, onRetry, onSearch }: { error: unknown; onRetry: () => void; onSearch?: () => void }) {
  const code = error instanceof ApiError ? error.code : ''
  const notFound = code === 'hf_not_found'
  const unreachable = code === 'hf_unreachable'
  return (
    <div className="flex flex-col items-center gap-3 py-10 text-center">
      <p className="max-w-sm text-[13px] text-muted">
        {notFound
          ? "We couldn't find this exact model on Hugging Face — the local folder name may not match its repo. Try searching for it instead."
          : unreachable
            ? 'Hugging Face is unreachable — check your connection.'
            : error instanceof ApiError
              ? error.message
              : 'Could not load this repo.'}
      </p>
      <div className="flex items-center gap-2">
        {notFound && onSearch && (
          <Button size="sm" onClick={() => { track('models', 'search_hf_from_error'); onSearch() }}>Search Hugging Face</Button>
        )}
        <Button size="sm" variant="outline" onClick={() => { track('models', 'retry_hf_repo_load'); onRetry() }}>Retry</Button>
      </div>
    </div>
  )
}

/** Derive a search term from a repo id: drop the owner, strip a -GGUF suffix, and
 *  turn separators into spaces (e.g. "unsloth/Gemma-4-E4B-GGUF" → "Gemma 4 E4B"). */
function repoSearchTerm(repo: string | null): string {
  if (!repo) return ''
  const name = repo.split('/').pop() ?? repo
  return name.replace(/[-_]?gguf$/i, '').replace(/[-_]+/g, ' ').trim()
}

export function fmtSize(b: number): string {
  return b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`
}
