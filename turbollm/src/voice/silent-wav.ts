// A clip of silence, built in code, for the GPU warm-up (voice-service.ts): transcribing it makes the GPU compile its
// kernels for a model before the user speaks. Nothing is shipped or downloaded for it.

const HEADER_BYTES = 44
const BYTES_PER_SAMPLE = 2

/** A 16-bit mono PCM WAV of `ms` milliseconds of zeros. */
export function silentWav(ms = 1000, sampleRate = 16000): Blob {
  const dataBytes = Math.round((sampleRate * ms) / 1000) * BYTES_PER_SAMPLE
  const wav = Buffer.alloc(HEADER_BYTES + dataBytes)
  writeHeader(wav, sampleRate, dataBytes)
  return new Blob([wav], { type: 'audio/wav' })
}

function writeHeader(wav: Buffer, sampleRate: number, dataBytes: number): void {
  wav.write('RIFF', 0, 'ascii')
  wav.writeUInt32LE(HEADER_BYTES - 8 + dataBytes, 4)
  wav.write('WAVEfmt ', 8, 'ascii')
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * BYTES_PER_SAMPLE, 28)
  wav.writeUInt16LE(BYTES_PER_SAMPLE, 32)
  wav.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34)
  wav.write('data', 36, 'ascii')
  wav.writeUInt32LE(dataBytes, 40)
}
