// Video Support — time inputs and labels for the media app methods and CLI
// (Requirements REQ-018 AC1, REQ-019 AC3).
//
// A time is seconds (a number or a numeric string, decimals allowed) or a
// clock string `h:mm:ss[.s]` / `mm:ss[.s]`. Labels use h:mm:ss when the
// recording is an hour or longer, and m:ss otherwise.

export type MediaTimeInput = number | string

/** Seconds for a time input, or null for a negative or unreadable one. */
export function parseMediaTime(input: unknown): number | null {
  if (typeof input === 'number') return Number.isFinite(input) && input >= 0 ? input : null
  if (typeof input !== 'string') return null
  const text = input.trim()
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text)
  const clock = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(text)
  if (!clock) return null
  const [, h, m, s] = clock
  const minutes = Number(m)
  const seconds = Number(s)
  if (seconds >= 60 || (h !== undefined && minutes >= 60)) return null
  return Number(h ?? 0) * 3600 + minutes * 60 + seconds
}

/** Clamp a parsed time to the duration (REQ-018 AC1). */
export function clampMediaTime(seconds: number, duration: number): { time: number; clamped: boolean } {
  if (Number.isFinite(duration) && seconds > duration) return { time: duration, clamped: true }
  return { time: seconds, clamped: false }
}

/** `m:ss`, or `h:mm:ss` when `duration` (default: the time itself) is ≥ 1 h. */
export function formatMediaTime(seconds: number, duration: number = seconds): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const ss = String(s).padStart(2, '0')
  if (Number.isFinite(duration) && duration >= 3600) return `${h}:${String(m).padStart(2, '0')}:${ss}`
  return `${h * 60 + m}:${ss}`
}
