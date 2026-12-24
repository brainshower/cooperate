import type { FinishedChime, VoiceSound } from '../../shared/voice'
type Note = [OscillatorType, number, number, number, number?]
const sounds: Record<Exclude<VoiceSound, 'finished'> | FinishedChime, Note[]> = {
  start: [['sine', 660, 0, 80], ['sine', 990, 70, 170]],
  stop: [['sine', 990, 0, 80], ['sine', 660, 70, 170]],
  cancel: [['triangle', 330, 0, 120], ['triangle', 247, 110, 260]],
  soft: [['sine', 1047, 0, 220], ['sine', 1319, 110, 340], ['sine', 1568, 220, 560]],
  bright: [['triangle', 1319, 0, 180], ['triangle', 1760, 120, 480]],
  wood: [['sine', 880, 0, 90], ['sine', 2640, 0, 40, .3], ['sine', 1175, 120, 320]],
  failed: [['triangle', 440, 0, 160], ['triangle', 349, 150, 380]],
  'needs-you': [['sine', 988, 0, 150], ['sine', 988, 220, 450]],
}
const peaks = { start: .8, stop: .8, cancel: .7, soft: .6, bright: .5, wood: .7, failed: .7, 'needs-you': .7 }
const listeners = new Set<(sound: VoiceSound) => void>()
export function observeVoiceSounds(listener: (sound: VoiceSound) => void): () => void {
  listeners.add(listener); return () => { listeners.delete(listener) }
}
export function playTone(sound: VoiceSound, opts: { enabled: boolean; chime: FinishedChime }): void {
  if (!opts.enabled) return
  listeners.forEach((listener) => listener(sound))
  const key = sound === 'finished' ? opts.chime : sound
  try {
    const context = new AudioContext()
    void context.resume()
    const at = context.currentTime
    for (const [type, frequency, start, end, peak] of sounds[key]) {
      const oscillator = context.createOscillator()
      const gain = context.createGain()
      oscillator.type = type
      oscillator.frequency.setValueAtTime(frequency, at + start / 1000)
      gain.gain.setValueAtTime(.0001, at + start / 1000)
      gain.gain.linearRampToValueAtTime((peak ?? peaks[key]) * .25, at + (start + 5) / 1000)
      gain.gain.exponentialRampToValueAtTime(.0001, at + end / 1000)
      oscillator.connect(gain); gain.connect(context.destination)
      oscillator.start(at + start / 1000); oscillator.stop(at + end / 1000)
    }
    setTimeout(() => { void context.close() }, Math.max(...sounds[key].map((n) => n[3])) + 50)
  } catch { /* A missing audio output must not prevent recording or visible feedback. */ }
}
