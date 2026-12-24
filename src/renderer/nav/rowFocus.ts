// Arrow keys between the rows of one sidebar list ([data-nav-row] inside the
// nearest [data-nav-rows] container): Up and Down move one row, Home and End
// go to the first and last.
import type React from 'react'

export function moveRowFocus(event: React.KeyboardEvent<HTMLElement>): boolean {
  const { key } = event
  if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return false
  const container = event.currentTarget.closest('[data-nav-rows]')
  if (!container) return false
  const rows = [...container.querySelectorAll<HTMLElement>('[data-nav-row]')]
  const index = rows.indexOf(event.currentTarget)
  if (index < 0 || rows.length === 0) return false
  const next = key === 'Home' ? 0 : key === 'End' ? rows.length - 1
    : Math.max(0, Math.min(rows.length - 1, index + (key === 'ArrowDown' ? 1 : -1)))
  event.preventDefault()
  rows[next].focus()
  return true
}
