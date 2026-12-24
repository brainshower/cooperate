// Test Plan: external-tools §4.3.6
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import type { ToolRecord } from '../../shared/externalTools/types'
import { createToolHost } from './toolHost'
import { createToolSecrets } from './toolSecrets'
import { createToolStore } from './toolStore'
import { startFakeHttpMcp } from './testServers/http'

test('T-U-21a.3.11 uses Bearer for the generic key and respects a named header', async () => {
  const seen: Record<string, string | undefined>[] = []
  const mcp = await startFakeHttpMcp({ async handleExtra(req) {
    seen.push({ authorization: req.headers.authorization, key: req.headers['x-key'] as string })
    return false
  } })
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-key-'))
  const host = createToolHost(createToolStore(dir), createToolSecrets(dir))
  const tool: ToolRecord = { id: 'sample', name: 'Sample', kind: 'web', url: mcp.url, signIn: 'key', enabled: true, actions: {} }
  try {
    expect((await host.test(tool, { key: 'fake-bearer' })).health.status).toBe('connected')
    expect(seen[0]).toStrictEqual({ authorization: 'Bearer fake-bearer', key: undefined })
    seen.length = 0
    expect((await host.test({ ...tool, headers: { 'X-Key': { secret: true } } }, { 'header:X-Key': 'fake-header' })).health.status).toBe('connected')
    expect(seen[0]).toStrictEqual({ authorization: undefined, key: 'fake-header' })
  } finally {
    await host.dispose()
    await mcp.close()
    await fs.rm(dir, { force: true, recursive: true })
  }
})
