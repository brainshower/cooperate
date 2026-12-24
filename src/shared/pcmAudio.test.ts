// Voice Models Test Plan T-U-007: 16 kHz mono 16-bit audio for a speech server.
import { expect, test } from 'vitest'
import { PCM_SAMPLE_RATE, PcmResampler, pcmBytes, wavFromPcm } from './pcmAudio'

const text = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length))

test('T-U-007 the WAV header says RIFF/WAVE, PCM, 16 kHz, mono, 16-bit, and the data length', () => {
  const samples = Int16Array.from([0, 1000, -1000, 32767, -32768])
  const wav = wavFromPcm([pcmBytes(samples.subarray(0, 2)), pcmBytes(samples.subarray(2))])
  const view = new DataView(wav.buffer)
  expect(text(wav, 0, 4)).toBe('RIFF')
  expect(view.getUint32(4, true)).toBe(36 + 10)
  expect(text(wav, 8, 8)).toBe('WAVEfmt ')
  expect(view.getUint32(16, true)).toBe(16)
  expect(view.getUint16(20, true)).toBe(1)
  expect(view.getUint16(22, true)).toBe(1)
  expect(view.getUint32(24, true)).toBe(16_000)
  expect(view.getUint32(28, true)).toBe(32_000)
  expect(view.getUint16(32, true)).toBe(2)
  expect(view.getUint16(34, true)).toBe(16)
  expect(text(wav, 36, 4)).toBe('data')
  expect(view.getUint32(40, true)).toBe(10)
  expect(wav).toHaveLength(54)
  expect([0, 1, 2, 3, 4].map(i => view.getInt16(44 + i * 2, true))).toStrictEqual([0, 1000, -1000, 32767, -32768])
})

test('T-U-007 an empty segment is a valid empty WAV, and a stray odd byte is dropped', () => {
  expect(new DataView(wavFromPcm([]).buffer).getUint32(40, true)).toBe(0)
  const odd = wavFromPcm([new Uint8Array([1, 0, 2])])
  expect(new DataView(odd.buffer).getUint32(40, true)).toBe(2)
  expect(odd).toHaveLength(46)
})

test('T-U-007 48 kHz in blocks of any size becomes 16 kHz: one sample per three, averaged', () => {
  const resampler = new PcmResampler(48_000)
  const second = Float32Array.from({ length: 48_000 }, (_, i) => Math.sin(2 * Math.PI * 440 * i / 48_000) * 0.5)
  const out: number[] = []
  for (let start = 0; start < second.length; start += 128) out.push(...resampler.push(second.subarray(start, start + 128)))
  expect(out).toHaveLength(PCM_SAMPLE_RATE)
  // A 440 Hz tone keeps its level and its shape.
  const expected = (n: number) => (second[3 * n] + second[3 * n + 1] + second[3 * n + 2]) / 3
  for (const n of [0, 100, 5_000, 15_999]) expect(out[n] / 0x7fff).toBeCloseTo(expected(n), 3)
})

test('T-U-007 44.1 kHz comes out at 16 kHz too, across uneven blocks', () => {
  const resampler = new PcmResampler(44_100)
  let count = 0
  for (const size of [441, 1000, 3, 42_656]) count += resampler.push(new Float32Array(size).fill(0.25)).length
  expect(Math.abs(count - 16_000)).toBeLessThanOrEqual(1)
  expect(resampler.push(new Float32Array(441).fill(0.25)).every(sample => sample === Math.round(0.25 * 0x7fff))).toBe(true)
})

test('T-U-007 16 kHz passes through, and samples past full scale are clipped, not wrapped', () => {
  const resampler = new PcmResampler(16_000)
  expect([...resampler.push(Float32Array.from([0, 0.5, -0.5, 2, -2, Number.NaN]))]).toStrictEqual([0, 16384, -16384, 32767, -32768, 0])
  expect(() => new PcmResampler(0)).toThrow(RangeError)
})
