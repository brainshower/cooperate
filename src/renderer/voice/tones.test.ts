// Test Plan: voice-interface §4.1.5
import { afterEach, expect, vi, test } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { FakeAudioContext } from './__tests__/fakeMedia'
afterEach(() => vi.unstubAllGlobals())
test('T-U-024 T-U-025 schedules the six distinct synthesized sounds within their limits', async () => {
  const { playTone } = await import('./tones')
  const limits = { start: .25, stop: .25, cancel: .3, finished: .6, failed: .4, 'needs-you': .5 }
  const contexts: FakeAudioContext[] = []
  vi.stubGlobal('AudioContext', class extends FakeAudioContext { constructor() { super(); contexts.push(this) } })
  for (const sound of Object.keys(limits) as (keyof typeof limits)[]) {
    playTone(sound, { enabled: true, chime: 'soft' })
    const notes = contexts.at(-1)!.notes
    expect(notes.length).toBeGreaterThan(0)
    expect(Math.max(...notes.map((n) => n.end))).toBeLessThanOrEqual(limits[sound])
  }
  expect(contexts[0].notes.map((n) => n.frequency)).toStrictEqual([660, 990])
  expect(contexts[1].notes.map((n) => n.frequency)).toStrictEqual([990, 660])
})
test('T-U-026 schedules no audio with sounds disabled', async () => {
  const { playTone } = await import('./tones')
  const create = vi.fn()
  vi.stubGlobal('AudioContext', create)
  playTone('start', { enabled: false, chime: 'soft' })
  expect(create).not.toHaveBeenCalled()
})
test('T-U-025 creates no Audio element and no blob: or data: URL for any of the six sounds', async () => {
  const { playTone } = await import('./tones')
  const contexts: FakeAudioContext[] = []
  vi.stubGlobal('AudioContext', class extends FakeAudioContext { constructor() { super(); contexts.push(this) } })
  const audio = vi.fn(); vi.stubGlobal('Audio', audio)
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:unused')
  try {
    for (const sound of ['start', 'stop', 'cancel', 'finished', 'failed', 'needs-you'] as const) playTone(sound, { enabled: true, chime: 'soft' })
    expect(contexts).toHaveLength(6)
    expect(audio).not.toHaveBeenCalled(); expect(createObjectURL).not.toHaveBeenCalled()
  } finally { createObjectURL.mockRestore() }
  // A data: URL needs no API call, so the source is checked for one as well.
  expect(readFileSync(path.resolve(__dirname, 'tones.ts'), 'utf8')).not.toMatch(/data:|blob:|new Audio\b|<audio/)
})
