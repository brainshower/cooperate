import { afterEach, beforeEach, expect, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createVcsCapability } from './vcs'
import { makeTestTemp } from '../../test/testTempFolder'
const exec = promisify(execFile)
const access = { scopeId: 'monitor-test' }
const vcs = createVcsCapability({ env: () => process.env, scopeId: access.scopeId })
const empty = { branch: null, dirty: false, branches: [] }
let root: string
beforeEach(async () => { root = makeTestTemp('monitor-') })
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })
const git = (...args: string[]) => exec('git', ['-C', root, ...args])
test('treats plain folders normally and detects initialization and removal', async () => {
  await expect(vcs.monitorStatus(root, access)).resolves.toStrictEqual(empty)
  await git('init', '-b', 'monitor-test')
  await expect(vcs.monitorStatus(root, access)).resolves.toMatchObject({ branch: 'monitor-test', dirty: false })
  await fs.rm(path.join(root, '.git'), { recursive: true })
  await expect(vcs.monitorStatus(root, access)).resolves.toStrictEqual(empty)
})
test('supports nested folders, tracked changes, worktrees and detached HEAD', async () => {
  await git('init', '-b', 'monitor-test')
  await fs.writeFile(path.join(root, 'file'), 'first')
  await git('add', '.')
  await git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'initial')
  const nested = path.join(root, 'nested')
  await fs.mkdir(nested)
  await expect(vcs.monitorStatus(nested, access)).resolves.toMatchObject({ branch: 'monitor-test', dirty: false })
  await fs.writeFile(path.join(root, 'file'), 'changed')
  await expect(vcs.monitorStatus(nested, access)).resolves.toMatchObject({ dirty: true })
  const worktree = path.join(root, 'worktree')
  await git('worktree', 'add', '-b', 'other', worktree)
  await expect(vcs.monitorStatus(worktree, access)).resolves.toMatchObject({ branch: 'other', dirty: false })
  await git('checkout', '--detach')
  await expect(vcs.monitorStatus(root, access)).resolves.toMatchObject({ branch: null, dirty: true })
})
test('preserves inaccessible directory errors', async () => {
  await expect(vcs.monitorStatus(path.join(root, 'missing'), access)).rejects.toThrow()
})
