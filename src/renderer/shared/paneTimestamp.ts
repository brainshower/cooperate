/** Calendar-relative pane/comment timestamp, independent of the OS locale. */
export function formatPaneTime(value: string | number | Date): string {
  const date = new Date(value)
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
}
export function formatPaneTimestamp(value: string | number | Date, now: number | Date = Date.now()): string {
  const date = new Date(value), today = new Date(now)
  // Compare calendar days, including across daylight-saving transitions.
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
  const days = (day(today) - day(date)) / 86400000
  const label = days === 0 ? 'Today' : days === 1 ? 'Yesterday' : days > 1 && days < 7
    ? date.toLocaleDateString('en-US', { weekday: 'long' })
    : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(date.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) })
  return `${label} ${formatPaneTime(date)}`
}
