// Test Plan: external-tools §4.4.5
import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { expect, vi, test } from 'vitest'
import { keepToolReplyOpen } from './approvalReply'

test('T-I-21a.4.11 keeps the bridge body alive until the approval settles', async () => {
  vi.useFakeTimers()
  const response = Object.assign(new EventEmitter(), { write: vi.fn(), writeHead: vi.fn(), destroyed: false })
  try {
    let finish!: (value: string) => void
    const result = keepToolReplyOpen(response as unknown as ServerResponse, () => new Promise(resolve => { finish = resolve }))
    expect(response.writeHead).toHaveBeenCalledWith(200, { 'Content-Type': 'application/json' })
    expect(response.write).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(360_000)
    expect(response.write).toHaveBeenCalledTimes(13)
    finish('approved')
    await expect(result).resolves.toBe('approved')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(response.write).toHaveBeenCalledTimes(13)
  } finally { vi.useRealTimers() }
})
