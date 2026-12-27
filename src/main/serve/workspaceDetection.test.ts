// Workspace detection — inaccessible metadata must never authorize creation.
// Test Plan: open-existing-workspace §1
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, test } from 'vitest'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { checkFolder, makeWorkspaceFolder } from './serverFolders'

let root: string
let metadata: string
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'workspace-detection-'))
  metadata = path.join(root, PROJECT_DIR)
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

// Requirement: REQ-005: If the marker path is obstructed, the folder check shall refuse detection and creation.
describe('T-U-23.4.90 obstructed metadata blocks workspace creation', () => {
  it('rejects a directory at the saved workspace path', async () => {
    await mkdir(path.join(metadata, 'workspace.json'), { recursive: true })

    await expect(checkFolder(root)).resolves.toStrictEqual({ ok: false, reason: 'cant-open' })
    await expect(makeWorkspaceFolder(root)).resolves.toStrictEqual({ ok: false, reason: 'cant-open' })
  })

  it('rejects a file in place of the metadata directory', async () => {
    await writeFile(metadata, 'occupied')

    await expect(checkFolder(root)).resolves.toStrictEqual({ ok: false, reason: 'cant-open' })
    await expect(makeWorkspaceFolder(root)).resolves.toStrictEqual({ ok: false, reason: 'cant-open' })
  })
})

// Requirement: REQ-005: If the account cannot inspect the metadata directory, the folder check shall report a failure.
test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('T-U-23.4.91 inaccessible metadata is a failed check', async () => {
  await mkdir(metadata)
  await chmod(metadata, 0)
  try {
    await expect(checkFolder(root)).resolves.toStrictEqual({ ok: false, reason: 'cant-open' })
  } finally {
    await chmod(metadata, 0o700)
  }
})

// Requirement: REQ-003: When a server checks a saved workspace for opening, the result shall include its custom name.
test('T-U-23.4.92 a pre-join check reads the saved name even without a layout', async () => {
  await mkdir(metadata)
  await writeFile(path.join(metadata, 'workspace.json'), JSON.stringify({ version: 1, name: 'Field notes', color: '' }))

  await expect(checkFolder(root, { forOpening: true })).resolves.toStrictEqual({ ok: true, hasWorkspace: true, workspaceName: 'Field notes' })
})

// Requirement: REQ-005: When saved metadata cannot be parsed, verification shall fail instead of treating the folder as new.
test('T-U-23.4.93 damaged workspace metadata cannot be verified for opening', async () => {
  await mkdir(metadata)
  await writeFile(path.join(metadata, 'workspace.json'), '{broken')

  await expect(checkFolder(root, { forOpening: true })).resolves.toStrictEqual({ ok: false, reason: 'cant-open' })
})
