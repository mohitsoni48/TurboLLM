// Speaking: the device's own voices, behind one small interface.
//
// Text-to-speech stays on the device the user is listening on. In a browser and in the desktop app that is the Web
// Speech API (`speechSynthesis`), which speaks with the operating system's voices and needs nothing downloaded. The
// Android app's WebView has no working `speechSynthesis` (its voice list is empty there), so the app injects a small
// bridge to Android's TextToSpeech instead, `window.TurboLLMNative`; the page talks to whichever is there.
//
// The voice follows the text. Each piece is read by a voice for the language it is written in (language.ts tells the
// language, voice-choice.ts picks the voice), so a reply in Spanish is not read by the English voice the browser
// happens to list first.
//
// Only voices that work offline are used by default: Chrome and Android's speech engine also list network voices,
// and reading a local model's answer aloud should not send it to a server unless the user has said it may.
import { detectLanguage, languageScript } from './language'
import { completeLength, sentenceEnds, speakableText, speechPieces } from './speakable'
import { chooseVoice, usableVoices, voiceLanguage, type TtsVoice } from './voice-choice'

export type { TtsVoice }

export interface SpeakOptions {
  /** A {@link TtsVoice} id; '' picks one for the language of what is read. */
  voiceId: string
  /** 1 is the voice's normal speed. */
  rate: number
  /** Voices that speak through a server may be used for a language the device has no voice for. */
  allowOnline?: boolean
  /** The language of the text, when the caller knows it (a sample sentence): it is not worked out from the text. */
  language?: string
}

/** A language with nothing on this device to read it, and what read it instead. */
export interface MissingVoice {
  /** The language of the text, as a primary subtag ('ja'). */
  language: string
  /** The voice that stood in for one, if the device has any. */
  stoodIn: TtsVoice | null
  /** An online voice speaks the language; the user has not allowed those. */
  onlineOnly: boolean
  /** The text was left unread: it is in a script the stand-in cannot read at all. */
  skipped: boolean
}

/** One piece on its way to the engine. */
interface Utterance {
  text: string
  voice: TtsVoice | null
  /** The text's language, for an engine whose voice does not say what it speaks. */
  language: string | null
  rate: number
}

/** What the engine says about the piece it is reading, where it says anything. */
interface PieceEvents {
  started(): void
  /** The engine is at the word starting at `charIndex` of the piece. */
  boundary(charIndex: number): void
  paused(): void
  resumed(): void
}

interface TtsBackend {
  voices(): TtsVoice[]
  /** Have the engine list its voices, where it lists them only when asked (the Android app's). */
  listVoices?: () => void
  /** Whether it can speak, where that is not simply "it lists a voice": the Android app's lists none until asked. */
  canSpeak?: () => boolean
  /** Voices load late in some browsers; call back when the list changes. Returns the unsubscribe. */
  onVoices(listener: () => void): () => void
  /** Speak one piece. `done(true)` when it was spoken to the end, `done(false)` when it failed or was cut short. */
  speak(utterance: Utterance, done: (spoken: boolean) => void, events: PieceEvents): void
  cancel(): void
  /** Hold the piece being said where it is, for an engine that can. */
  pause?(): void
  resume?(): void
  /** How a duck holds the piece being said: paused where pausing is reliable, else cut and said again (arch §2.5). */
  duckMode(): DuckMode
  /** Opens the place this device's voices are added, where the page can open it. */
  installVoices?: () => void
}

export type DuckMode = 'pause' | 'requeue'

/** Whether this engine's pause() can be trusted (spikes.md §4: false for every family until P3b-L measures one).
 *  Set by the wiring from the echo policy's PAUSE_RELIABLE. */
let pauseReliable = false

export function setTtsPauseReliable(reliable: boolean): void {
  pauseReliable = reliable
}

/** The Android app's bridge (TurboLLM-Android, TtsBridge.kt): a message port the app injects into its own page only
 *  (never into a chat artifact's sandboxed frame). Both directions carry JSON text:
 *
 *    page → app   {"type":"tts.voices"}
 *                 {"type":"tts.speak","id":"u1","text":"…","voice":"<voice id or ''>","lang":"<language or ''>","rate":1}
 *                 {"type":"tts.stop"}
 *                 {"type":"tts.install"}                      (open the speech engine's voice downloads)
 *    app → page   {"type":"tts.voices","voices":[{"id":"…","name":"…","lang":"en-US","local":true}]}   (empty: nothing can speak)
 *                 {"type":"tts.done","id":"u1","ok":true}
 */
interface NativePort {
  postMessage(message: string): void
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void
}

function nativePort(): NativePort | null {
  const port = (globalThis as { TurboLLMNative?: Partial<NativePort> }).TurboLLMNative
  return port && typeof port.postMessage === 'function' && typeof port.addEventListener === 'function' ? (port as NativePort) : null
}

function androidBackend(port: NativePort): TtsBackend {
  let voices: TtsVoice[] = []
  /** Whether the app has been asked for its voices, and whether it has answered. Its speech engine starts with the
   *  first message it is sent, and most sessions never ask for speech (TtsBridge.kt): so it is sent nothing until
   *  there is something to say or a list of voices to show, and until it answers it is taken to be able to speak. */
  let asked = false
  let answered = false
  let next = 0
  const voiceListeners = new Set<() => void>()
  const pending = new Map<string, (spoken: boolean) => void>()
  const send = (message: Record<string, unknown>): boolean => {
    try {
      port.postMessage(JSON.stringify(message))
      return true
    } catch {
      return false // the port went with its page
    }
  }
  port.addEventListener('message', (event) => {
    let message: { type?: unknown; id?: unknown; ok?: unknown; voices?: unknown }
    try {
      message = JSON.parse(String(event.data)) as typeof message
    } catch {
      return
    }
    if (message.type === 'tts.voices' && Array.isArray(message.voices)) {
      answered = true
      voices = (message.voices as Array<{ id?: unknown; name?: unknown; lang?: unknown; local?: unknown }>)
        .filter((v) => typeof v?.id === 'string' && typeof v.name === 'string')
        // `local` is absent from an app that only ever listed on-device voices.
        .map((v) => ({ id: v.id as string, name: v.name as string, lang: typeof v.lang === 'string' ? v.lang : '', local: v.local !== false }))
      for (const listener of voiceListeners) listener()
    } else if (message.type === 'tts.done' && typeof message.id === 'string') {
      const done = pending.get(message.id)
      pending.delete(message.id)
      done?.(message.ok === true)
    }
  })
  // The voices arrive as the answer to this, and again each time it is asked.
  const listVoices = () => {
    if (asked) return
    asked = true
    send({ type: 'tts.voices' })
  }
  // Asked again when the app comes back to the front: that is where the user returns from, having added a voice.
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (asked && document.visibilityState === 'visible') send({ type: 'tts.voices' })
    })
  }
  return {
    voices: () => voices,
    listVoices,
    canSpeak: () => !answered || voices.length > 0,
    onVoices: (listener) => {
      voiceListeners.add(listener)
      return () => voiceListeners.delete(listener)
    },
    speak: (utterance, done, events) => {
      listVoices() // the pieces after this one are then read by a voice chosen from the list
      const id = `u${++next}`
      pending.set(id, done)
      const message = { type: 'tts.speak', id, text: utterance.text, voice: utterance.voice?.id ?? '', lang: utterance.language ?? '', rate: utterance.rate }
      if (!send(message)) {
        pending.delete(id)
        done(false)
        return
      }
      // The app reports no start and no words: the piece is taken to start as it is handed over.
      events.started()
    },
    cancel: () => {
      // The app answers nothing for what it was told to stop: settle those here.
      const waiting = [...pending.values()]
      pending.clear()
      send({ type: 'tts.stop' })
      for (const done of waiting) done(false)
    },
    // The app cannot pause: a duck stops the piece and says it again.
    duckMode: () => 'requeue',
    installVoices: () => { send({ type: 'tts.install' }) },
  }
}

function webSpeechBackend(synth: SpeechSynthesis): TtsBackend {
  const toVoice = (v: SpeechSynthesisVoice): TtsVoice => ({ id: v.voiceURI, name: v.name, lang: v.lang.replace(/_/g, '-'), local: v.localService, isDefault: v.default })
  return {
    voices: () => synth.getVoices().map(toVoice),
    onVoices: (listener) => {
      synth.addEventListener?.('voiceschanged', listener)
      return () => synth.removeEventListener?.('voiceschanged', listener)
    },
    speak: (spoken, done, events) => {
      const utterance = new SpeechSynthesisUtterance(spoken.text)
      const voice = spoken.voice ? synth.getVoices().find((v) => v.voiceURI === spoken.voice?.id) : undefined
      if (voice) {
        utterance.voice = voice
        utterance.lang = voice.lang
      } else if (spoken.language) {
        // No voice of ours to name: the browser is told the language and picks.
        utterance.lang = spoken.language
      }
      utterance.rate = spoken.rate
      let settled = false
      const settle = (ok: boolean) => {
        if (settled) return
        settled = true
        done(ok)
      }
      utterance.onend = () => settle(true)
      utterance.onerror = () => settle(false)
      utterance.onstart = () => events.started()
      utterance.onboundary = (e) => { if (e.name === 'word') events.boundary(e.charIndex) }
      utterance.onpause = () => events.paused()
      utterance.onresume = () => events.resumed()
      synth.speak(utterance)
    },
    cancel: () => synth.cancel(),
    pause: () => synth.pause(),
    resume: () => synth.resume(),
    duckMode: () => (pauseReliable ? 'pause' : 'requeue'),
  }
}

let cachedBackend: TtsBackend | null | undefined

function backend(): TtsBackend | null {
  if (cachedBackend !== undefined) return cachedBackend
  const port = nativePort()
  if (port) {
    cachedBackend = androidBackend(port)
  } else if (typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined') {
    cachedBackend = webSpeechBackend(window.speechSynthesis)
  } else {
    cachedBackend = null
  }
  return cachedBackend
}

/** For tests: forget which backend was found, so the next call looks again. */
export function resetTtsBackend(): void {
  cachedBackend = undefined
  speaker.forgetMissing()
}

/** Every voice the engine lists, the online ones included, in the engine's order. */
export function ttsAllVoices(): TtsVoice[] {
  const b = backend()
  b?.listVoices?.()
  return b?.voices() ?? []
}

/** The voices to choose from: those that speak on this device (or every voice when the device reports none as local;
 *  some Linux speech setups mark nothing), and the online ones too when they are allowed. Sorted by language, then
 *  name. */
export function ttsVoices(allowOnline = false): TtsVoice[] {
  return usableVoices(ttsAllVoices(), allowOnline).sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name))
}

export function onTtsVoices(listener: () => void): () => void {
  return backend()?.onVoices(listener) ?? (() => {})
}

/** Whether anything can be spoken here: a speech engine with at least one voice. A browser with the API and no voice
 *  (Chrome on Linux without speech-dispatcher) would accept text and stay silent, so it does not count. */
export function ttsAvailable(): boolean {
  const b = backend()
  return b !== null && (b.canSpeak?.() ?? b.voices().length > 0)
}

/** Opens the place this device's voices are added, or null where the page cannot (a browser: the user goes to the
 *  system's speech settings themselves). */
export function ttsVoiceInstaller(): (() => void) | null {
  return backend()?.installVoices ?? null
}

/** The user's own languages, most wanted first. */
function preferredLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return ['en']
  if (navigator.languages?.length) return navigator.languages
  return navigator.language ? [navigator.language] : ['en']
}

/** PURE: the language one piece is read in, given the language of the reading it belongs to. The piece's own counts
 *  only when it is in another script (a Japanese sentence in an English reply): one sentence is too little to tell
 *  Spanish from Portuguese or Russian from Ukrainian, and a voice that changed on a guess would be worse than an
 *  accent. */
export function pieceLanguage(piece: string, reading: string | null): string | null {
  const own = detectLanguage(piece)
  if (!own || !reading || own === reading) return own ?? reading
  return languageScript(own) === languageScript(reading) ? reading : own
}

/** PURE: whether a stand-in voice would make nothing of text in `language`. A voice of a Latin-script language given
 *  Japanese or Arabic stays silent on some systems and spells out "letter, letter, letter" on others, so such text is
 *  skipped; a wrong accent on a script the voice does read (German by an English voice) is still worth hearing. Only
 *  that one direction is sure: voices of other scripts are built to read Latin text too. */
export function cannotRead(voice: TtsVoice | null, language: string): boolean {
  if (!voice) return false
  return languageScript(language) !== 'latin' && languageScript(voiceLanguage(voice.lang)) === 'latin'
}

const CANCEL_SETTLE_MS = 80
/** A reply still arriving is not started on until this much of it is here, unless its language is already plain: its
 *  first words ("¡Claro!") are too few to tell, and would be read by the wrong voice. */
const LANGUAGE_WAIT_CHARS = 80
/** How much more of a reply has to arrive before its language is looked at again. */
const LANGUAGE_RECHECK_CHARS = 40
/** Past this much, the start of a reply has said what language it is in. */
const LANGUAGE_SETTLED_CHARS = 2000

/** A reply being read as it is written: give it the Markdown so far each time more arrives, then end it. */
export interface SpeechStream {
  update(markdownSoFar: string): void
  /** The reply is complete: speak what is left of it. */
  end(finalMarkdown: string): void
}

/** What a piece of a reading is: part of the reply, or a filler said while a tool runs (never heard as the reply). */
export type SpeechKind = 'reply' | 'filler'

/** One piece of a reading waiting for the engine. */
export interface SpeechRecord {
  text: string
  kind: SpeechKind
  /** Where the piece starts in the reading's spoken text. */
  spokenFrom: number
}

/** The engine reached a word. */
export interface WordProgress {
  readingId: string
  kind: SpeechKind
  word: string
  /** Where the word starts in `piece`. */
  at: number
  /** The piece being said. */
  piece: string
  rate: number
  /** The engine reports no words: this one is when it is likely said, at {@link WORDS_PER_SECOND}. */
  estimated: boolean
}

/** A piece of a reading started, was paused or resumed, or ended (spoken out, failed or stopped). */
export interface PieceStateProgress {
  readingId: string
  /** What the piece is: a filler is sound, never the reply being heard. */
  kind: SpeechKind
  state: 'start' | 'pause' | 'resume' | 'end'
}

export type SpeechProgress = WordProgress | PieceStateProgress

/** How fast speech goes at rate 1, for an engine that does not say where it is. */
export const WORDS_PER_SECOND = 2.6

/** An engine that reports words reports the first one as it starts; without one by now, the words are estimated. */
export const BOUNDARY_GRACE_MS = 100

/** PURE: the pieces `text` is read in, each with where it starts in the reading (`text` starts at `from`). A piece the
 *  splitter joined from sentences with several spaces between is not in the text word for word: it is placed where the
 *  previous piece ended. */
export function speechRecords(text: string, from: number): SpeechRecord[] {
  let cursor = 0
  return speechPieces(text).map((piece) => {
    const found = text.indexOf(piece, cursor)
    const at = found < 0 ? cursor : found
    cursor = at + piece.length
    return { text: piece, kind: 'reply', spokenFrom: from + at }
  })
}

/** What of the reading so far was heard, when it is cut short. */
export interface HeardReading {
  id: string
  /** The spoken text heard: whole pieces said to the end, and the current one up to its last finished sentence. */
  heardSpoken: string
}

/** PURE: how much of a piece was heard when the engine was last at the word starting at `lastBoundary`: up to the last
 *  sentence end at or before it. Without a reported word, nothing of it: an estimate is not something heard. */
export function heardOfPiece(piece: string, lastBoundary: number | null): string {
  return piece.slice(0, sentenceStartAt(piece, lastBoundary)).trim()
}

/** PURE: what is left to say of a piece cut while the engine was at the word starting at `lastBoundary`: from the start
 *  of the sentence it was in, so a duck that resumes says that sentence whole (arch §1.3, `unduck`). */
function restOfPiece(record: SpeechRecord, lastBoundary: number | null): SpeechRecord {
  const from = sentenceStartAt(record.text, lastBoundary)
  const rest = record.text.slice(from)
  const text = rest.trimStart()
  return { ...record, text, spokenFrom: record.spokenFrom + from + rest.length - text.length }
}

/** Where the sentence holding the word at `lastBoundary` starts; with no word reported, the start of the piece. */
function sentenceStartAt(piece: string, lastBoundary: number | null): number {
  if (lastBoundary === null) return 0
  return sentenceEnds(piece).filter((end) => end <= lastBoundary).pop() ?? 0
}

/** One piece being said: where it has got to, by the engine's word boundaries or, from an engine without them, by an
 *  estimate that the first real boundary replaces. */
class SaidPiece {
  /** The last word boundary the engine reported in this piece, or null. */
  lastBoundary: number | null = null
  private lastWordAt = -1
  private estimate: ReturnType<typeof setTimeout>[] = []

  constructor(
    private readonly readingId: string,
    readonly record: SpeechRecord,
    private readonly rate: number,
    private readonly tell: (progress: SpeechProgress) => void,
  ) {}

  start(): void {
    this.tellState('start')
    this.estimateWords()
  }

  boundary(charIndex: number): void {
    this.stopEstimate()
    this.lastBoundary = charIndex
    this.sayWordAt(charIndex, false)
  }

  pause(): void {
    this.stopEstimate()
    this.tellState('pause')
  }

  resume(): void {
    this.tellState('resume')
    if (this.lastBoundary === null) this.estimateWords()
  }

  end(): void {
    this.stopEstimate()
    this.tellState('end')
  }

  /** The words not said yet at the pace of speech, once the engine has had its moment to report a real one. */
  private estimateWords(): void {
    const gap = 1000 / (WORDS_PER_SECOND * this.rate)
    const ahead = wordsOf(this.record.text).filter((w) => w.at > this.lastWordAt)
    ahead.forEach((word, i) => {
      const after = Math.max(BOUNDARY_GRACE_MS, Math.round(i * gap))
      this.estimate.push(setTimeout(() => this.sayWordAt(word.at, true), after))
    })
  }

  private stopEstimate(): void {
    for (const timer of this.estimate) clearTimeout(timer)
    this.estimate = []
  }

  /** Each word once, in order: a boundary for a word the estimate already gave is not given again. */
  private sayWordAt(charIndex: number, estimated: boolean): void {
    const word = wordFrom(this.record.text, charIndex)
    if (!word || word.at <= this.lastWordAt) return
    this.lastWordAt = word.at
    const { kind, text: piece } = this.record
    this.tell({ readingId: this.readingId, kind, word: word.word, at: word.at, piece, rate: this.rate, estimated })
  }

  private tellState(state: PieceStateProgress['state']): void {
    this.tell({ readingId: this.readingId, kind: this.record.kind, state })
  }
}

function wordsOf(text: string): { word: string; at: number }[] {
  return [...text.matchAll(/\S+/g)].map((m) => ({ word: m[0], at: m.index }))
}

/** The word at `charIndex`, or the next one when an engine points at the space before it. */
function wordFrom(text: string, charIndex: number): { word: string; at: number } | null {
  const pattern = /\s*(\S+)/y
  pattern.lastIndex = charIndex
  const m = pattern.exec(text)
  return m ? { word: m[1], at: charIndex + m[0].length - m[1].length } : null
}

/** What is being read aloud, one thing at a time. Reading something else, or stop(), ends the current reading. */
class Speaker {
  private queue: SpeechRecord[] = []
  /** The piece the engine is saying now, for word progress. */
  private said: SaidPiece | null = null
  /** The reply pieces of the reading in progress said to the end, for what was heard of it. */
  private heardPieces: string[] = []
  /** Counts the readings that are only a filler, for their ids. */
  private fillerReadings = 0
  /** A filler piece cut on purpose (dropFillers): its ending unspoken is not the reading failing. */
  private droppedFiller: SaidPiece | null = null
  private readonly progressListeners = new Set<(progress: SpeechProgress) => void>()
  private speaking = false
  /** What the reading in progress is of (a message id), or null when silent. */
  private current: string | null = null
  /** Set while a stream may still add pieces, so an empty queue is a pause and not the end. */
  private streaming = false
  private ended: { id: string; completed: boolean } | null = null
  private readingFailed = false
  /** Goes up at each new reading, so a piece ending late cannot continue one that was replaced. */
  private generation = 0
  private options: SpeakOptions = { voiceId: '', rate: 1 }
  /** The language of the reading in progress, once it can be told. */
  private language: string | null = null
  /** The language last told from a reading: what a reply too short to tell ("¡Claro!", "Ja, genau.") is taken to be
   *  in. A conversation keeps to its language far more often than it changes, and the alternative, the system's
   *  language, is the guess that made every short answer English. */
  private recent: string | null = null
  /** Nothing is spoken before this time: Chrome drops an utterance handed to it in the same breath as a cancel(). */
  private holdUntil = 0
  private readonly listeners = new Set<() => void>()
  private readonly missingListeners = new Set<(missing: MissingVoice) => void>()
  /** The languages already reported as having no voice: once each is enough. */
  private readonly reported = new Set<string>()
  /** The same, within the reading in progress. */
  private readonly reportedNow = new Set<string>()
  /** The reading in progress was asked for by hand (the button), not started by a reply arriving. */
  private asked = false
  /** Speech was heard over the reading: it is held until unduck. `paused`: the engine holds the piece being said (pause
   *  mode); otherwise that piece was cut and waits at the head of the queue (requeue mode). */
  private ducked: { paused: boolean } | null = null
  /** Speech was heard before the reply's reading began: the next stream starts held, until unduck, stop or interrupt. */
  private holdNextStream = false

  /** The id of what is being read, for the button that shows "stop". */
  activeId = (): string | null => this.current

  /** The language being read in, else the one last told from a reading; null while none could be told. */
  readingLanguage = (): string | null => (this.current !== null ? this.language ?? this.recent : this.recent)

  /** Why the most recently ended reading stopped, scoped to that reading. */
  lastOutcome = (): { id: string; completed: boolean } | null => this.ended

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Hear about text in a language this device has no voice for, once per language. */
  onVoiceMissing = (listener: (missing: MissingVoice) => void): (() => void) => {
    this.missingListeners.add(listener)
    return () => this.missingListeners.delete(listener)
  }

  /** Hear which word is being said, and when each piece starts, pauses, resumes and ends. */
  onProgress = (listener: (progress: SpeechProgress) => void): (() => void) => {
    this.progressListeners.add(listener)
    return () => this.progressListeners.delete(listener)
  }

  /** Report a missing voice again the next time it is met: the device's voices may have changed. */
  forgetMissing(): void {
    this.reported.clear()
    this.recent = null
  }

  /** Read a whole message. */
  speak(id: string, markdown: string, opts: SpeakOptions): void {
    this.begin(id, opts)
    this.asked = true
    const text = speakableText(markdown)
    if (!opts.language) this.heard(detectLanguage(text))
    this.enqueue(speechRecords(text, 0))
    this.streaming = false
    this.finishIfIdle()
  }

  /** Read a message that is still arriving. */
  stream(id: string, opts: SpeakOptions): SpeechStream {
    this.begin(id, opts)
    this.startHeldIfDuckedBefore()
    this.streaming = true
    const generation = this.generation
    let spoken = 0
    let heardAt = 0
    const listen = (text: string, final: boolean) => {
      if (opts.language || heardAt >= LANGUAGE_SETTLED_CHARS) return
      if (!final && text.length - heardAt < LANGUAGE_RECHECK_CHARS) return
      heardAt = text.length
      this.heard(detectLanguage(text))
    }
    const say = (text: string, upTo: number) => {
      // What was said is never said twice, even if the text ahead of it was reshaped as more of the reply arrived.
      const from = Math.min(spoken, upTo)
      if (upTo > from) this.enqueue(speechRecords(text.slice(from, upTo), from))
      spoken = Math.max(spoken, upTo)
    }
    return {
      update: (markdownSoFar) => {
        if (generation !== this.generation) return
        const text = speakableText(markdownSoFar)
        listen(text, false)
        if (this.language === null && text.length < LANGUAGE_WAIT_CHARS) return
        say(text, completeLength(text))
      },
      end: (finalMarkdown) => {
        if (generation !== this.generation) return
        const text = speakableText(finalMarkdown)
        listen(text, true)
        say(text, text.length)
        this.streaming = false
        this.finishIfIdle()
      },
    }
  }

  /** A short filler while a tool runs (plan P5-3): said after the piece being read, unless more of the reply arrives
   *  first, which drops it. With nothing being read it is a reading of its own, `filler:<n>`. It is never heard as part
   *  of a reply. */
  interject(text: string): void {
    const filler: SpeechRecord = { text, kind: 'filler', spokenFrom: 0 }
    if (this.current !== null) {
      this.queue.push(filler)
      this.next()
      return
    }
    this.begin(`filler:${++this.fillerReadings}`, this.options)
    this.enqueue([filler])
    this.finishIfIdle()
  }

  /** A call of the reply asks for approval: no filler may be said over the prompt. Queued fillers go, a filler being said
   *  is cut (the reading it is in reads on), and a reading that is only a filler ends. The reply's own pieces stay. */
  dropFillers(): void {
    if (this.current?.startsWith('filler:')) {
      this.stop()
      return
    }
    this.queue = this.queue.filter((r) => r.kind !== 'filler')
    if (this.said?.record.kind !== 'filler' || !this.speaking) return
    this.droppedFiller = this.said
    this.holdUntil = Date.now() + CANCEL_SETTLE_MS
    backend()?.cancel()
  }

  /** Speech was heard over the reading (arch §1.3 `duck`): hold it. The piece being said is paused, or cut to be said
   *  again from the start of its sentence; nothing more is started, and the reading does not end, until unduck. With
   *  nothing read yet, the reply's reading that streams next starts held. */
  duck(): void {
    const b = backend()
    if (this.ducked !== null || !b) return
    if (this.current === null) {
      this.holdNextStream = true
      return
    }
    const pause = this.speaking && b.duckMode() === 'pause'
    this.ducked = { paused: pause }
    if (pause) b.pause?.()
    else if (this.speaking) this.requeueSaidPiece(b)
  }

  /** The speech heard was not a turn: the reading goes on from where it was held. */
  unduck(): void {
    this.holdNextStream = false
    if (this.ducked === null) return
    const { paused } = this.ducked
    this.ducked = null
    if (paused) backend()?.resume?.()
    else this.next()
  }

  /** Stop the reading, saying what of it was heard (null when nothing was being read). */
  interrupt(): HeardReading | null {
    if (this.current === null) {
      this.holdNextStream = false
      return null
    }
    const heard = { id: this.current, heardSpoken: this.heardSoFar() }
    this.stop()
    return heard
  }

  stop(): void {
    this.holdNextStream = false
    if (this.current === null && !this.speaking) return
    this.generation++
    this.queue = []
    this.speaking = false
    this.streaming = false
    this.endPiece()
    this.ended = this.current === null ? this.ended : { id: this.current, completed: false }
    this.current = null
    backend()?.cancel()
    this.releaseDuck()
    this.announce()
  }

  private begin(id: string, opts: SpeakOptions): void {
    this.readingFailed = false
    this.generation++
    this.queue = []
    this.heardPieces = []
    this.endPiece()
    if (this.speaking) {
      backend()?.cancel()
      this.holdUntil = Date.now() + CANCEL_SETTLE_MS
    }
    this.releaseDuck()
    this.speaking = false
    this.current = id
    this.options = opts
    this.language = opts.language ?? null
    this.asked = false
    this.reportedNow.clear()
    this.announce()
  }

  private startHeldIfDuckedBefore(): void {
    if (!this.holdNextStream) return
    this.holdNextStream = false
    this.ducked = { paused: false }
  }

  private enqueue(records: SpeechRecord[]): void {
    // The reply's own words came before the filler was said: it is no longer needed.
    if (records.some((r) => r.kind === 'reply')) this.queue = this.queue.filter((r) => r.kind !== 'filler')
    this.queue.push(...records)
    this.next()
  }

  private next(): void {
    const b = backend()
    if (this.speaking || this.ducked !== null || !b) return
    const wait = this.holdUntil - Date.now()
    if (wait > 0) {
      const generation = this.generation
      setTimeout(() => { if (generation === this.generation) this.next() }, wait)
      return
    }
    const { voiceId, rate, allowOnline = false } = this.options
    const voices = b.voices()
    let record: SpeechRecord | undefined
    let language: string | null = null
    let voice: TtsVoice | null = null
    // The next piece there is a voice to read with.
    while ((record = this.queue.shift()) !== undefined) {
      language = this.options.language ?? pieceLanguage(record.text, this.language ?? this.recent)
      const choice = chooseVoice(voices, { voiceId, language, allowOnline, preferred: preferredLanguages() })
      voice = choice.voice
      if (!choice.missing) break
      const skipped = cannotRead(choice.voice, choice.missing)
      this.reportMissing({ language: choice.missing, stoodIn: choice.voice, onlineOnly: choice.onlineOnly, skipped })
      if (!skipped) break
      this.readingFailed = true
    }
    if (record === undefined) {
      this.finishIfIdle()
      return
    }
    this.speaking = true
    const generation = this.generation
    const said = this.sayPiece(record, rate)
    b.speak({ text: record.text, voice, language: language ? voiceLanguage(language) : null, rate }, (completed) => {
      // A piece cut by a duck ends late, after it was put back in the queue: that ending is not the reading's.
      if (generation !== this.generation || said !== this.said) return
      if (!completed && said !== this.droppedFiller) this.readingFailed = true
      else if (completed && said.record.kind === 'reply') this.heardPieces.push(said.record.text)
      this.speaking = false
      this.endPiece()
      this.next()
    }, this.pieceEvents(said))
  }

  private sayPiece(record: SpeechRecord, rate: number): SaidPiece {
    const readingId = this.current ?? ''
    this.said = new SaidPiece(readingId, record, rate, (progress) => {
      for (const listener of this.progressListeners) listener(progress)
    })
    return this.said
  }

  /** The engine's events for `said`, dropped once another piece (or none) is being said. */
  private pieceEvents(said: SaidPiece): PieceEvents {
    const ifCurrent = (event: () => void) => () => { if (this.said === said) event() }
    return {
      started: ifCurrent(() => said.start()),
      boundary: (charIndex) => { if (this.said === said) said.boundary(charIndex) },
      paused: ifCurrent(() => said.pause()),
      resumed: ifCurrent(() => said.resume()),
    }
  }

  /** Requeue mode: what of the piece being said was heard stays heard; the rest, from the start of the sentence it was
   *  cut in, goes back to the head of the queue, and the engine is cut. */
  private requeueSaidPiece(b: TtsBackend): void {
    const said = this.said
    if (said === null) return
    const heard = heardOfPiece(said.record.text, said.lastBoundary)
    if (heard && said.record.kind === 'reply') this.heardPieces.push(heard)
    const rest = restOfPiece(said.record, said.lastBoundary)
    if (rest.text) this.queue.unshift(rest)
    this.speaking = false
    this.endPiece()
    this.holdUntil = Date.now() + CANCEL_SETTLE_MS
    b.cancel()
  }

  /** A held reading is stopped or replaced: a paused engine is resumed after its cancel, or it would hold the next. */
  private releaseDuck(): void {
    const paused = this.ducked?.paused ?? false
    this.ducked = null
    if (paused) backend()?.resume?.()
  }

  private heardSoFar(): string {
    // A filler being said is never heard reply (arch §2.5), only a reply piece counts.
    const said = this.said?.record.kind === 'reply' ? this.said : null
    const current = said ? heardOfPiece(said.record.text, said.lastBoundary) : ''
    return [...this.heardPieces, current].filter(Boolean).join(' ')
  }

  private endPiece(): void {
    this.said?.end()
    this.said = null
  }

  /** The language of the reading in progress, as just told from its text; null leaves what is known. */
  private heard(language: string | null): void {
    if (!language) return
    this.language = language
    this.recent = language
  }

  /** Once per language, so replies read as they arrive do not repeat it. A reading asked for by hand that leaves
   *  text unread says so each time: otherwise the button would seem to do nothing. */
  private reportMissing(missing: MissingVoice): void {
    const again = missing.skipped && this.asked && !this.reportedNow.has(missing.language)
    if (this.reported.has(missing.language) && !again) return
    this.reported.add(missing.language)
    this.reportedNow.add(missing.language)
    for (const listener of this.missingListeners) listener(missing)
  }

  private finishIfIdle(): void {
    if (this.speaking || this.streaming || this.ducked !== null || this.queue.length > 0 || this.current === null) return
    this.ended = { id: this.current, completed: !this.readingFailed }
    this.current = null
    this.announce()
  }

  private announce(): void {
    for (const listener of this.listeners) listener()
  }
}

/** The page's one voice. */
export const speaker = new Speaker()
