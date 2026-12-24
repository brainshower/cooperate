// Test Plan: optimization-capture §4.4.2
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import type { CaptureStatisticsData } from '../../shared/optimizationCapture'
import { CaptureStatistics } from './CaptureStatistics'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('T-I-24.1.15 opens the chart with a busy placeholder, then provides labelled gaps and matching table rows', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const today = new Date().toLocaleDateString('sv-SE')
  const first = new Date(Date.parse(today) - 2 * 86_400_000).toISOString().slice(0, 10)
  const figures: CaptureStatisticsData = {
    at: new Date().toISOString(), bytes: 600, events: 7, sessions: 1, workspaces: 1, flags: 0, lastFlagTs: null,
    toolCalls: 0, toolErrors: 0, bashCalls: 0, bashFailed: 0, appCrashes: 0, panelCrashes: 0,
    days: [{ day: first, bytes: 500, events: 6 }, { day: today, bytes: 100, events: 1 }]
  }
  let finish!: (data: CaptureStatisticsData) => void
  const response = new Promise<CaptureStatisticsData>(resolve => { finish = resolve })
  try {
    act(() => root.render(<CaptureStatistics collected={figures} paused={false} sizeCap={1000} read={() => response} />))
    act(() => host.querySelector('button')!.click())
    const row = host.querySelector('[data-anchor="optimization-capture-collected"]')!
    expect(row.getAttribute('aria-busy')).toBe('true')
    expect(row.querySelector('.settings-capture-tiles')?.children).toHaveLength(8)
    expect(row.querySelectorAll('.settings-capture-bar')).toHaveLength(0)

    await act(async () => finish(figures))
    expect(row.getAttribute('aria-busy')).toBe('false')
    const chart = row.querySelector('[role="img"]')!
    expect(chart.getAttribute('aria-label')).toContain('last 3 days')
    const bars = [...chart.querySelectorAll('button')]
    expect(bars).toHaveLength(3)
    expect(bars[1].getAttribute('aria-label')).toContain('0 B · 0 events')
    expect(bars[1].firstElementChild).toHaveProperty('style.height', '0%')
    expect(bars.at(-1)?.hasAttribute('data-today')).toBe(true)
    const table = row.querySelector('table')!
    expect(table.caption?.textContent).toBe(chart.getAttribute('aria-label'))
    expect(table.tBodies[0].rows).toHaveLength(3)
    expect(row.querySelector('.settings-capture-chart-axis')?.textContent).toContain('Today')
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})

function renderStatistics(props: Parameters<typeof CaptureStatistics>[0]) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(<CaptureStatistics {...props} />))
  return { host, row: () => host.querySelector('[data-anchor="optimization-capture-collected"]')!, close: () => { act(() => root.unmount()); host.remove() } }
}

const synthetic = (at: string, days: CaptureStatisticsData['days'], workspaces = 5): CaptureStatisticsData => ({
  at, bytes: days.reduce((sum, day) => sum + day.bytes, 0), events: 7, sessions: 3, workspaces, flags: 0, lastFlagTs: null,
  toolCalls: 0, toolErrors: 0, bashCalls: 0, bashFailed: 0, appCrashes: 0, panelCrashes: 0, days,
})

test('T-I-24.1.15 collapsed shows the summary and View statistics with no figures; Nothing yet has no button', () => {
  const today = new Date().toLocaleDateString('sv-SE')
  const shown = renderStatistics({ collected: synthetic(new Date().toISOString(), [{ day: today, bytes: 2_000, events: 7 }]), paused: false, sizeCap: 1e9, read: async () => null })
  try {
    const button = shown.row().querySelector('button')!
    expect(button.textContent).toContain('View statistics')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(shown.row().querySelector('.settings-capture-tiles')).toBeNull()
    expect(shown.row().textContent).toContain('over 1 day')
  } finally { shown.close() }
  const empty = renderStatistics({ collected: null, paused: false, sizeCap: 1e9, read: async () => null })
  try {
    expect(empty.row().textContent).toContain('Nothing yet')
    expect(empty.row().querySelector('button')).toBeNull()
  } finally { empty.close() }
})

test('T-I-24.1.15 a read that returns nothing, or fails, shows a dash in every figure and the error line', async () => {
  const today = new Date().toLocaleDateString('sv-SE')
  const collected = synthetic(new Date().toISOString(), [{ day: today, bytes: 2_000, events: 7 }])
  for (const read of [async () => null, async () => { throw new Error('synthetic read failure') }]) {
    const shown = renderStatistics({ collected, paused: false, sizeCap: 1e9, read })
    try {
      await act(async () => shown.row().querySelector('button')!.click())
      const values = [...shown.row().querySelectorAll('.settings-capture-tile strong')].map(value => value.textContent)
      expect(values).toStrictEqual(Array(8).fill('—'))
      expect(shown.row().querySelector('[role="alert"]')?.textContent).toBe("Couldn't read the journal's figures.")
      expect(shown.row().getAttribute('aria-busy')).toBe('false')
    } finally { shown.close() }
  }
})

test('T-I-24.1.15 paused figures cover the days up to when they were read, the range carries its year, and one workspace is singular', async () => {
  // Figures last read on 10 Dec 2025, shown long after while paused.
  const days = [{ day: '2025-11-11', bytes: 4_000, events: 3 }, { day: '2025-12-10', bytes: 6_000, events: 4 }]
  const collected = synthetic('2025-12-10T12:00:00.000Z', days, 1)
  const shown = renderStatistics({ collected, paused: true, sizeCap: 1e9, read: async () => collected })
  try {
    expect(shown.row().textContent).toContain('over 30 days')
    expect(shown.row().textContent).toContain(', as of ')
    await act(async () => shown.row().querySelector('button')!.click())
    const tiles = [...shown.row().querySelectorAll('.settings-capture-tile')].map(tile => tile.textContent ?? '')
    expect(tiles[0]).toContain('30 days')
    expect(tiles[0]).toMatch(/2025/)
    expect(tiles[0].match(/2025/g)).toHaveLength(1)
    expect(tiles[2]).toContain('in 1 workspace')
    expect(tiles[2]).not.toContain('workspaces')
    const bars = shown.row().querySelectorAll('.settings-capture-bar')
    expect(bars).toHaveLength(30)
    expect(shown.row().querySelector('[data-today]')).toBeNull()
    expect(shown.row().querySelector('.settings-capture-chart-axis')?.textContent).not.toContain('Today')
    expect(bars[0].getAttribute('aria-label')).not.toMatch(/2025/)
  } finally { shown.close() }
})

test('T-I-24.1.15 a bar shows one tooltip with date, size and events on hover and on keyboard focus, and Settings opens again collapsed', async () => {
  const today = new Date().toLocaleDateString('sv-SE')
  const first = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10)
  const figures = synthetic(new Date().toISOString(), [{ day: first, bytes: 31_000_000, events: 41_200 }])
  vi.useFakeTimers()
  let shown = renderStatistics({ collected: figures, paused: false, sizeCap: 1e9, read: async () => figures })
  try {
    await act(async () => { shown.row().querySelector('button')!.click() })
    await act(async () => { await vi.runOnlyPendingTimersAsync() })
    const bars = [...shown.row().querySelectorAll<HTMLButtonElement>('.settings-capture-bar')]
    expect(bars).toHaveLength(2)
    act(() => { bars[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    act(() => { vi.advanceTimersByTime(300) })
    const tooltips = () => [...document.querySelectorAll('[role="tooltip"]')].map(tip => tip.textContent)
    expect(tooltips()).toHaveLength(1)
    expect(tooltips()[0]).toMatch(/· 31 MB · 41,200 events$/)
    act(() => { bars[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    expect(tooltips()).toStrictEqual([])
    act(() => bars[1].focus())
    act(() => { vi.advanceTimersByTime(300) })
    expect(tooltips()).toStrictEqual([expect.stringMatching(/· 0 B · 0 events$/)])
    act(() => bars[1].blur())
    // Closing Settings and opening it again: collapsed, no figures in the page.
    shown.close()
    shown = renderStatistics({ collected: figures, paused: false, sizeCap: 1e9, read: async () => figures })
    expect(shown.row().querySelector('button')?.getAttribute('aria-expanded')).toBe('false')
    expect(shown.row().querySelector('.settings-capture-tiles')).toBeNull()
  } finally {
    shown.close()
    vi.useRealTimers()
  }
})
