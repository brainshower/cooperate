import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, vi, it } from 'vitest'

vi.mock('./logger', () => ({ default: { warn: vi.fn() } }))

import { resolveTrustedWorkspaceRoot } from './workspaceRoots'
import { makeTestTemp } from '../test/testTempFolder'

const tempDirs: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe(resolveTrustedWorkspaceRoot, () => {
  it('falls back to the JS realpath implementation for WinFsp-style native failures', async () => {
    const root = makeTestTemp('workspace-root-')
    tempDirs.push(root)
    vi.spyOn(fs, 'realpath').mockRejectedValueOnce(
      Object.assign(new Error('unknown realpath error'), { code: 'UNKNOWN' }),
    )

    await expect(resolveTrustedWorkspaceRoot(root)).resolves.toBe(path.resolve(root))
  })

  it('preserves the selected path form after validating its canonical alias', async () => {
    const selected = path.resolve('/mapped-drive/project')
    vi.spyOn(fs, 'realpath').mockResolvedValue('/server/share/project')
    vi.spyOn(fs, 'stat').mockResolvedValue({ isDirectory: () => true } as Awaited<ReturnType<typeof fs.stat>>)

    await expect(resolveTrustedWorkspaceRoot(selected)).resolves.toBe(selected)
  })
})
