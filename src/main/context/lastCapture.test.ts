// T-I-005 — main's last-capture holder and broadcast (REQ-009).
// Test Plan: context-service §4.1.9
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CaptureRecord } from '../../shared/contextCapture'

const { broadcastToAll } = vi.hoisted(() => ({ broadcastToAll: vi.fn() }))
vi.mock('../windowRegistry', () => ({ broadcastToAll }))
vi.mock('electron', () => ({ BrowserWindow: {} }))

import { clearLastCapture, getLastCapture, receiveCapture } from './lastCapture'
import { CONTEXT_CAPTURE_BROADCAST } from '../../shared/ipc-channels'

function record(seq: number, extra: Partial<CaptureRecord> = {}): CaptureRecord {
  return {
    envelope: { capturedAt: '2026-09-21T10:00:00.000Z', path: [{ kind: 'workspace', id: 'ws', label: 'Cate', detail: { truncated: false } }], rendering: { windowId: 1, panel: null, location: null } },
    seq, source: 'readout', assemblyMs: 1, windowId: 1, readoutFocused: false, ...extra,
  }
}

beforeEach(() => { clearLastCapture(); broadcastToAll.mockClear() })
afterEach(() => { clearLastCapture() })

describe(receiveCapture, () => {
  it('T-I-005 keeps exactly one record, overwritten per capture, and broadcasts every record to every window', () => {
    expect(getLastCapture()).toBeNull()
    expect(receiveCapture(record(1))).toBe(true)
    expect(getLastCapture()?.seq).toBe(1)
    expect(receiveCapture(record(2, { source: 'copy', windowId: 9 }))).toBe(true)
    expect(getLastCapture()?.seq).toBe(2)
    expect(broadcastToAll).toHaveBeenCalledTimes(2)
    expect(broadcastToAll).toHaveBeenLastCalledWith(CONTEXT_CAPTURE_BROADCAST, expect.objectContaining({ seq: 2 }))
  })

  it('T-I-005 a readout-focused capture is broadcast but not held; a live read is not held', () => {
    receiveCapture(record(1))
    expect(receiveCapture(record(2, { readoutFocused: true }))).toBe(false)
    expect(getLastCapture()?.seq).toBe(1)
    expect(broadcastToAll).toHaveBeenLastCalledWith(CONTEXT_CAPTURE_BROADCAST, expect.objectContaining({ seq: 2, readoutFocused: true }))
    expect(receiveCapture(record(3, { source: 'live' }))).toBe(false)
    expect(getLastCapture()?.seq).toBe(1)
  })

  it('ignores malformed payloads', () => {
    expect(receiveCapture(null)).toBe(false)
    expect(receiveCapture({ seq: 'x' })).toBe(false)
    expect(getLastCapture()).toBeNull()
    expect(broadcastToAll).not.toHaveBeenCalled()
  })
})
