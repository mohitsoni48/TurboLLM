// Settings → Voice → Read aloud: how TurboLLM reads replies aloud, with the device's own voices. Whether a voice made
// online may be used is in Advanced.
import { useMemo } from 'react'
import { readAloudOptions, useAllTtsVoices, useSpeakingId, useTtsAvailable } from '../../../lib/voice/use-tts'
import { speaker, ttsVoiceInstaller } from '../../../lib/voice/tts'
import { languageName } from '../../../lib/voice/language'
import { sampleFor } from '../../../lib/voice/samples'
import { spokenLanguages, usableVoices } from '../../../lib/voice/voice-choice'
import { TTS_RATE_MAX, TTS_RATE_MIN, useVoiceStore, type ReadAloud } from '../../../stores/voice'
import { Button } from '../../../components/ui/button'
import { CARD, H2, READ_ALOUD_LABEL, SELECT, SelectRow, VOICE_SETTING_TITLE } from './voice-card-parts'

const SAMPLE_ID = 'voice-sample'
const READ_ALOUD_CHOICES: ReadAloud[] = ['off', 'voice', 'always']
/** How many of the languages the device speaks are named before the rest are counted. */
const LANGUAGES_SHOWN = 10

export function ReadAloudCard() {
  const off = !useTtsAvailable()
  const ttsRate = useVoiceStore((s) => s.ttsRate)
  const setTtsRate = useVoiceStore((s) => s.setTtsRate)
  const chosenLang = useChosenVoice()?.lang
  return (
    <section className={CARD}>
      <h2 className={H2}>Read aloud</h2>
      {off && (
        <p className="mb-2 text-[13px] text-muted">
          This device has no speech voice the browser can use, so replies cannot be read aloud here. On Linux, install speech-dispatcher with a voice; on Android, check that a text-to-speech engine is installed.
        </p>
      )}
      <VoicePicker off={off} />
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2 border-t border-border py-3">
        <Slider label="Speed" min={TTS_RATE_MIN} max={TTS_RATE_MAX} step={0.1} value={ttsRate} onChange={setTtsRate} fmt={(v) => `${v.toFixed(1)}×`} disabled={off} />
        <SampleButton off={off} chosenLang={chosenLang} />
      </div>
      <ReadRepliesAloud off={off} />
      {!off && <DeviceLanguages />}
    </section>
  )
}

function useUsableVoices() {
  const all = useAllTtsVoices()
  const onlineVoices = useVoiceStore((s) => s.onlineVoices)
  return useMemo(
    () => usableVoices(all, onlineVoices).sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name)),
    [all, onlineVoices],
  )
}

function useChosenVoice() {
  const voices = useUsableVoices()
  const ttsVoice = useVoiceStore((s) => s.ttsVoice)
  return voices.find((v) => v.id === ttsVoice)
}

function VoicePicker({ off }: { off: boolean }) {
  const voices = useUsableVoices()
  const chosen = useChosenVoice()
  const setTtsVoice = useVoiceStore((s) => s.setTtsVoice)
  return (
    <SelectRow label="Voice" hint="A reply is read by a voice for the language it is written in. A voice picked here is used for its own language.">
      <select aria-label="Voice" disabled={off} value={chosen ? chosen.id : ''} onChange={(e) => setTtsVoice(e.target.value)} className={SELECT}>
        <option value="">Automatic</option>
        {voices.map((v) => <option key={v.id} value={v.id}>{`${v.name} (${v.lang || 'language not given'})${v.local ? '' : ' · online'}`}</option>)}
      </select>
    </SelectRow>
  )
}

function DeviceLanguages() {
  const all = useAllTtsVoices()
  const onlineVoices = useVoiceStore((s) => s.onlineVoices)
  const languages = useMemo(
    () => spokenLanguages(all, onlineVoices).map(languageName).sort((a, b) => a.localeCompare(b)),
    [all, onlineVoices],
  )
  const install = ttsVoiceInstaller()
  return (
    <div className="border-t border-border py-3 text-[12px] text-muted">
      {languages.length > 0 && (
        <p>
          This device can read {languages.slice(0, LANGUAGES_SHOWN).join(', ')}
          {languages.length > LANGUAGES_SHOWN ? ` and ${languages.length - LANGUAGES_SHOWN} more` : ''}.
        </p>
      )}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <span>
          {install
            ? 'Voices for other languages are downloaded in your phone’s text-to-speech settings.'
            : 'Voices come from this device: add other languages in your system’s speech settings.'}
        </span>
        {install && <Button size="sm" variant="outline" onClick={install}>Get voices</Button>}
      </div>
    </div>
  )
}

function Slider({ label, value, min, max, step, onChange, fmt, disabled }: {
  label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; fmt: (v: number) => string; disabled?: boolean
}) {
  return (
    <div className="min-w-0 flex-1 basis-56">
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[14px] font-medium text-ink">{label}</span>
        <span className="font-mono text-[12px] text-muted">{fmt(value)}</span>
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[var(--accent)] disabled:opacity-60"
      />
    </div>
  )
}

function SampleButton({ off, chosenLang }: { off: boolean; chosenLang: string | undefined }) {
  const playing = useSpeakingId() === SAMPLE_ID
  const playSample = () => {
    if (playing) {
      speaker.stop()
      return
    }
    // In the chosen voice's language, or the user's own: a voice says little about itself reading another.
    const sample = sampleFor(chosenLang || navigator.language || 'en')
    speaker.speak(SAMPLE_ID, sample.text, { ...readAloudOptions(), language: sample.language })
  }
  return (
    <Button size="sm" variant="outline" disabled={off} onClick={playSample}>
      {playing ? 'Stop' : 'Play a sample'}
    </Button>
  )
}

/** The saved `readAloud` choice. A voice conversation reads every reply whatever this says, and the row says so. */
function ReadRepliesAloud({ off }: { off: boolean }) {
  const readAloud = useVoiceStore((s) => s.readAloud)
  const setReadAloud = useVoiceStore((s) => s.setReadAloud)
  return (
    <SelectRow label={VOICE_SETTING_TITLE.readAloud} hint="The speaker button on a reply reads it at any time." note="Every reply in a voice conversation">
      <select aria-label={VOICE_SETTING_TITLE.readAloud} disabled={off} value={readAloud} onChange={(e) => setReadAloud(e.target.value as ReadAloud)} className={SELECT}>
        {READ_ALOUD_CHOICES.map((mode) => <option key={mode} value={mode}>{READ_ALOUD_LABEL[mode]}</option>)}
      </select>
    </SelectRow>
  )
}
