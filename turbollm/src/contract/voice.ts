// Voice: speech-to-text through whisper.cpp (src/voice). Types only, shared with the web app (`@contract/voice`).
//
// Text-to-speech has no daemon side: the page speaks with the device's own voices (web/src/lib/voice/tts.ts), so
// nothing about it is here.

/** A whisper model: one from the catalog (voice/whisper-catalog.ts), or a ggml file the user put in the models
 *  folder themselves. */
export type SttModel = {
  /** What `speechToText.model` names: a catalog id (`base`, `large-v3-turbo-q5_0`) or, for a file that is not in the
   *  catalog, its file name. */
  id: string
  label: string
  /** Size of the download (the catalog's), or of the file on disk for one that is not in the catalog. */
  sizeBytes: number
  /** False for an English-only model (`*.en`). */
  multilingual: boolean
  /** One line on what it is good for. '' for a file that is not in the catalog. */
  note: string
  installed: boolean
  /** The model to start with on most machines. */
  recommended?: boolean
  /** A file found in the models folder that the catalog does not list. */
  custom?: boolean
  /** VRAM whisper needs to run this model on the GPU, weights plus buffers, in MB. */
  vramMb: number
}

/** Why a transcription runs: typed-in dictation, or a hands-free voice conversation (which may use a lighter model). */
export type SttPurpose = 'dictation' | 'conversation'

/** Why the next whisper start runs on the GPU or the CPU. */
export type SttDeviceReason =
  /** The GPU option is off. */
  | 'gpu_off'
  /** No GPU-capable whisper-server is installed or published here. */
  | 'no_gpu_build'
  /** The GPU build failed this session. */
  | 'gpu_failed'
  /** Free VRAM is below the model's need plus the reserve. */
  | 'not_enough_vram'
  /** No reading for a dedicated GPU (no reader for this vendor or OS, or it failed): the GPU is tried, and a crash
   *  falls back to the CPU. */
  | 'vram_unknown'
  | 'ok'

/** A ggml GPU backend a whisper-server build can use. The names match the engines' BackendId
 *  (src/engines/download.ts) where they overlap. TurboLLM installs or bundles only some of them (the GPU build table);
 *  the rest are here so a user's own build (custom path, Homebrew, a distro package) is reported as what it is. */
export type SttGpuBackend = 'cuda' | 'rocm' | 'vulkan' | 'sycl' | 'metal' | 'opencl'

/** Whether the GPU whisper runs on has its own VRAM or shares system memory (an iGPU, an APU, Apple Silicon, a phone). */
export type SttGpuMemory = 'dedicated' | 'shared'

/** Where the whisper-server binary a transcription runs on comes from. */
export type SttServerSource =
  /** The path saved in Settings. */
  | 'custom'
  /** Shipped inside the Android app. */
  | 'bundled'
  /** Installed by TurboLLM from whisper.cpp's own release (POST /api/v1/voice/server/install). */
  | 'managed'
  /** Found on this machine: Homebrew, a distro package, or a build on the PATH. */
  | 'system'

/** One download at a time: the whisper-server install, or a model. */
export type SttProgress = {
  phase: 'downloading' | 'extracting'
  /** 0..1 while downloading; -1 while its size is unknown or it is extracting. */
  pct: number
}

/** Why no whisper-server can be installed with one click here, so the page can say what to do instead. */
export type SttInstallHint =
  /** macOS: whisper.cpp publishes no macOS binary; Homebrew has it (`brew install whisper.cpp`). */
  | 'homebrew'
  /** The Android app runs only what it ships. */
  | 'android'
  /** No published binary for this machine: build whisper.cpp, then point Settings at its whisper-server. */
  | 'build'

export type SttStatus = {
  /** A recording can be transcribed now: a whisper-server and a model are both there. */
  available: boolean
  /** The whisper-server process. It starts on the first transcription and stops after a while unused. */
  state: 'stopped' | 'starting' | 'ready' | 'error'
  /** Why the last start or transcription failed, as a sentence. */
  error: string | null
  server: {
    source: SttServerSource | null
    /** The release a managed install came from (whisper.cpp tags them `b<number>`); '' otherwise. */
    version: string
    /** Whether POST /api/v1/voice/server/install can get one for this machine. */
    installable: boolean
    hint: SttInstallHint | null
    /** A path is saved in Settings but no file is there. */
    customMissing: boolean
    /** Whether the GPU option can do anything here. */
    gpu: boolean
    /** Why the GPU build (the Android app's Vulkan server, or the desktop GPU build) was given up on for this session,
     *  as a sentence: it could not start, found no GPU, or stopped while transcribing, and the CPU build has been used
     *  since. null while it has not failed. */
    gpuError: string | null
    installing: SttProgress | null
    installError: string | null
    gpuBuild: {
      /** 'installed': the GPU build is beside the CPU one; 'available': one can be installed here; 'none'. */
      state: 'installed' | 'available' | 'none'
      /** The installed build's backend, else the offered one. */
      backend: SttGpuBackend | null
      /** Download size where one is available or installed. */
      sizeBytes: number | null
      installing: SttProgress | null
      installError: string | null
    }
  }
  /** What the running (or last started) whisper-server used, read from its own output; null before a start. `name`:
   *  the adapter's own name when the backend printed one ("NVIDIA GeForce RTX 5070 Ti"), else ggml's device name
   *  ("CUDA0", "Vulkan0"). `backend` and `memory` are null on the CPU or when the output did not say. */
  runningOn: { device: 'gpu' | 'cpu'; name: string; backend: SttGpuBackend | null; memory: SttGpuMemory | null } | null
  /** The device the next start would pick for a conversation, and why. `freeVramMb`: the dedicated card's free VRAM;
   *  null for shared memory and when unreadable. */
  nextDevice: {
    device: 'gpu' | 'cpu'
    reason: SttDeviceReason
    freeVramMb: number | null
    needMb: number
    memory: SttGpuMemory | null
  } | null
  /** A background transcription of a short silent clip on the GPU, run so the GPU compiles its kernels for `model`
   *  before the user speaks. Real transcriptions use the CPU while it runs. null when none is running. */
  gpuWarmup: { model: string; backend: SttGpuBackend | null } | null
  /** The model each purpose uses now ('' when none is installed). */
  modelFor: Record<SttPurpose, string>
  /** The light model Automatic uses for a voice conversation when the dictation model would not run on the GPU:
   *  `conversationModelDefault` for the saved language (a catalog id), installed or not. */
  conversationLightModel: string
  /** The model transcriptions use: `speechToText.model` when it is installed, else the first installed one; '' when
   *  none is. */
  model: string
  models: SttModel[]
  /** The model download in flight, if any. */
  downloading: (SttProgress & { model: string }) | null
  /** The last model download that failed, until another starts. */
  downloadError: { model: string; message: string } | null
}

/** GET /api/v1/voice. Carries no file paths: a remote-access token that may chat may read it. */
export type VoiceStatus = {
  stt: SttStatus
}

/** POST /api/v1/voice/transcribe (multipart `file`, optional `language`). */
export type TranscribeResult = {
  /** The transcript, trimmed, on one line. '' when whisper heard no speech. */
  text: string
  /** Milliseconds whisper took, model load included when this call started it. */
  tookMs: number
}

/** Settings → Voice, the daemon's part (`speechToText` in GET/PATCH /api/v1/settings). */
export type SpeechToTextSettings = {
  /** The whisper model to use: an {@link SttModel} id. '' uses the first installed one. */
  model: string
  /** Spoken language as a whisper code (`en`, `de`, `pt`…) or `auto` to detect it per recording. */
  language: string
  /** A whisper-server binary to run instead of the one TurboLLM finds or installs. '' finds one. Host-only. */
  serverPath: string
  /** Let whisper use the GPU when its build can. Off by default: the chat model was fitted to the VRAM that is
   *  free, and a second model on the same card takes from it. */
  gpu: boolean
  /** The model a hands-free voice conversation transcribes with: '' = Automatic (the dictation model when it runs on
   *  the GPU, else Base for the language), or a model id. */
  conversationModel: string
}
