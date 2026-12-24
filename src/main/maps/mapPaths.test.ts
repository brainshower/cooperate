// Test Plan: map-panel §4.2.1
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { expect, test } from 'vitest'
import { requireMapPath } from './mapPaths'
test('T-U-5B.2.05 rejects symlink files and paths escaping the map', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'map-paths-'))
  try {
    await fs.writeFile(path.join(folder, 'real'), 'text'); await fs.symlink(path.join(folder, 'real'), path.join(folder, 'link'))
    await expect(requireMapPath(folder, path.join(folder, 'link'))).rejects.toMatchObject({ code: 'bad-args' })
    await expect(requireMapPath(folder, path.join(folder, '..', 'escaped'))).rejects.toMatchObject({ code: 'bad-args' })
  } finally { await fs.rm(folder, { recursive: true, force: true }) }
})
