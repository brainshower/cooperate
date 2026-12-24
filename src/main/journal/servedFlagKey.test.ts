// Test Plan: optimization-capture §4.5.1
import { afterEach, expect, vi, test } from 'vitest'

const settings = vi.hoisted(() => ({ optimizationCapture: { enabled: false } as { enabled: boolean } | undefined }))
vi.mock('../settingsFile', () => ({ getSetting: (key: string) => key === 'optimizationCapture' ? settings.optimizationCapture : undefined }))

import { flagKeyEnabled, onServedCaptureChange, resetServedFlagKeyForTests, servedCaptureCall, SERVED_CAPTURE_FRESH_MS } from './servedFlagKey'

const on = { settings: { enabled: true, folder: '~/journal', retentionDays: 30, sizeCapBytes: 5e9 }, status: 'recording', notes: [], collected: null, lastCleanup: null }
const off = { ...on, settings: { ...on.settings, enabled: false }, status: 'off' }

afterEach(() => {
  resetServedFlagKeyForTests()
  settings.optimizationCapture = { enabled: false }
  vi.useRealTimers()
})

test('T-I-24.1.17 the flag key is live for a window when this computer\'s capture or its server\'s, as last read, is on', async () => {
  const changed = vi.fn()
  const stop = onServedCaptureChange(changed)
  try {
    expect(flagKeyEnabled(5)).toBe(false)
    await expect(servedCaptureCall(5, 'get', [], async () => on)).resolves.toBe(on)
    expect(flagKeyEnabled(5)).toBe(true)
    expect(flagKeyEnabled(6)).toBe(false)
    expect(flagKeyEnabled(undefined)).toBe(false)
    expect(changed).toHaveBeenCalledOnce()
    // A paused server is still on: the key shows the paused notice (REQ-057 AC7).
    await servedCaptureCall(5, 'get', [], async () => ({ ...on, status: 'paused' }))
    expect(flagKeyEnabled(5)).toBe(true)
    expect(changed).toHaveBeenCalledOnce()
    // Other calls, and the flag reference lookup, say nothing about the setting.
    await servedCaptureCall(5, 'statistics', [], async () => null)
    await servedCaptureCall(5, 'get', [{ flagLocation: { panel: 'panel-fixture' } }], async () => ({}))
    expect(flagKeyEnabled(5)).toBe(true)
    await servedCaptureCall(5, 'get', [], async () => off)
    expect(flagKeyEnabled(5)).toBe(false)
    expect(changed).toHaveBeenCalledTimes(2)
    settings.optimizationCapture = { enabled: true }
    expect(flagKeyEnabled(5)).toBe(true)
    expect(flagKeyEnabled(undefined)).toBe(true)
  } finally { stop() }
})

test('T-I-24.1.17 a failed, missing or lapsed read of the server\'s capture turns the key off for that window', async () => {
  await servedCaptureCall(5, 'get', [], async () => on)
  await expect(servedCaptureCall(5, 'get', [], async () => { throw new Error('synthetic connection lost') })).rejects.toThrow('synthetic connection lost')
  expect(flagKeyEnabled(5)).toBe(false)
  await servedCaptureCall(5, 'get', [], async () => on)
  // An older server without `serve.capture` gives no overview.
  await servedCaptureCall(5, 'get', [], async () => null)
  expect(flagKeyEnabled(5)).toBe(false)
  vi.useFakeTimers()
  const changed = vi.fn()
  const stop = onServedCaptureChange(changed)
  try {
    await servedCaptureCall(5, 'get', [], async () => on)
    vi.advanceTimersByTime(SERVED_CAPTURE_FRESH_MS - 1)
    await servedCaptureCall(5, 'get', [], async () => on)
    vi.advanceTimersByTime(SERVED_CAPTURE_FRESH_MS - 1)
    expect(flagKeyEnabled(5)).toBe(true)
    vi.advanceTimersByTime(1)
    expect(flagKeyEnabled(5)).toBe(false)
    expect(changed).toHaveBeenCalledTimes(2)
  } finally { stop() }
})
