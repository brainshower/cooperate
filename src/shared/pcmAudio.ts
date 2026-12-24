/** Audio for a speech server: 16 kHz mono 16-bit PCM, little-endian. The window resamples
 *  the microphone to it as it records; the main process wraps it as WAV for a request. */
export const PCM_SAMPLE_RATE = 16_000

/** Turns float samples at the device's rate into 16 kHz Int16 samples, a block at a time.
 *  Each output sample is the average of the input samples it covers, which keeps what is
 *  above 8 kHz from folding back into speech. Leftover input waits for the next block. */
export class PcmResampler {
  private readonly ratio: number
  private pending = new Float32Array(0)
  private position = 0
  constructor(readonly inputRate: number, readonly outputRate = PCM_SAMPLE_RATE) {
    if (!(inputRate > 0) || !(outputRate > 0)) throw new RangeError()
    this.ratio = inputRate / outputRate
  }
  push(input: Float32Array): Int16Array {
    const data = new Float32Array(this.pending.length + input.length)
    data.set(this.pending); data.set(input, this.pending.length)
    const out: number[] = []
    let p = this.position
    while (p + this.ratio <= data.length) {
      const start = Math.floor(p)
      const end = Math.max(start + 1, Math.floor(p + this.ratio))
      let sum = 0
      for (let i = start; i < end; i++) sum += data[i]
      out.push(toInt16(sum / (end - start)))
      p += this.ratio
    }
    const kept = Math.min(Math.floor(p), data.length)
    this.pending = data.slice(kept)
    this.position = p - kept
    return Int16Array.from(out)
  }
}

function toInt16(sample: number): number {
  const clamped = Math.max(-1, Math.min(1, Number.isFinite(sample) ? sample : 0))
  return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff)
}

/** Int16 samples as little-endian bytes, the form they cross to the main process in. */
export function pcmBytes(samples: Int16Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2)
  const view = new DataView(bytes.buffer)
  samples.forEach((sample, i) => view.setInt16(i * 2, sample, true))
  return bytes
}

/** A WAV file (RIFF, PCM format 1, mono, 16-bit) around PCM bytes. A stray odd byte is dropped. */
export function wavFromPcm(parts: readonly Uint8Array[], sampleRate = PCM_SAMPLE_RATE): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const length = total - (total % 2)
  const wav = new Uint8Array(44 + length)
  const view = new DataView(wav.buffer)
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) wav[offset + i] = value.charCodeAt(i) }
  text(0, 'RIFF'); view.setUint32(4, 36 + length, true); text(8, 'WAVE')
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  text(36, 'data'); view.setUint32(40, length, true)
  let offset = 44
  for (const part of parts) {
    const take = Math.min(part.length, 44 + length - offset)
    wav.set(part.subarray(0, take), offset)
    offset += take
  }
  return wav
}
