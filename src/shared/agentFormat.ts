import { cliText } from './i18n/cliText'
// REQ-030: one duration and one token format for every Pi Agent panel figure.
// Both round down across unit boundaries so a figure never claims more than it is.

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** `now` · `Nm` · `Nh Mm` (`2h` when M is 0) · `Nd`; `ended` appends ` ago`. */
export function formatAgentDuration(ms: number, options: { ended?: boolean } = {}): string {
  const value = Number.isFinite(ms) ? Math.max(0, ms) : 0
  let text: string
  if (value < MINUTE) return 'now'
  if (value < HOUR) text = `${Math.floor(value / MINUTE)}m`
  else if (value < DAY) {
    const hours = Math.floor(value / HOUR)
    const minutes = Math.floor((value % HOUR) / MINUTE)
    text = minutes ? cliText('actorFormat.hoursMinutes', { hours: String(hours), minutes: String(minutes) }) : `${hours}h`
  } else text = `${Math.floor(value / DAY)}d`
  return options.ended ? `${text} ago` : text
}

/** `950` · `12.9k` · `184k` · `1.24M`; never `100.0k` or `1000k`. */
export function formatTokenCount(n: number): string {
  const value = Math.max(0, Math.round(n))
  if (value < 1000) return String(value)
  if (value < 100_000) {
    const thousands = Math.round(value / 100) / 10
    return thousands >= 100 ? '100k' : `${thousands.toFixed(1)}k`
  }
  if (value < 1_000_000) {
    const thousands = Math.round(value / 1000)
    return thousands >= 1000 ? '1.00M' : `${thousands}k`
  }
  return `${(value / 1_000_000).toFixed(2)}M`
}

export const formatEstimatedCost = (usd: number): string => `~$${usd.toFixed(2)} est.`
