// Artifacts REQ-001.2 (T-U-003): an artifact panel keeps its artifact id
// through the workspace file and back.
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { buildWorkspaceFile, projectFilesToSnapshot } from './sessionSerialize'
import type { SessionSnapshot } from '../../../shared/types'

test('T-U-003 artifactId round-trips through workspace save and restore', () => {
  const snapshot: SessionSnapshot = { workspaceId: 'ws', workspaceName: 'Test', rootPath: '/repo', panels: {
    viewer: { id: 'viewer', type: 'artifact', title: 'Vendor comparison', isDirty: false, owner: null, creatorActorId: 'human:x', artifactId: 'art_1a2b3c' },
  } }
  const file = JSON.parse(JSON.stringify(buildWorkspaceFile(snapshot, '/repo')))
  expect(file.panels.viewer.artifactId).toBe('art_1a2b3c')
  const restored = projectFilesToSnapshot(file, null, '/repo')
  expect(restored.panels?.viewer).toMatchObject({ type: 'artifact', artifactId: 'art_1a2b3c' })
})

test('T-U-003 the artifact id also travels in the cross-window panel report', () => {
  expect(readFileSync(new URL('./windowPanelSync.ts', import.meta.url), 'utf8')).toContain('artifactId: p.artifactId')
  expect(readFileSync(new URL('../../../main/windowPanels.ts', import.meta.url), 'utf8')).toContain('artifactId: p.artifactId')
})

test('a panel without an artifact id restores without one (the viewer then shows not found)', () => {
  const snapshot: SessionSnapshot = { workspaceId: 'ws', workspaceName: 'Test', rootPath: '/repo', panels: {
    viewer: { id: 'viewer', type: 'artifact', title: 'Artifact', isDirty: false, owner: null, creatorActorId: 'human:x' },
  } }
  const restored = projectFilesToSnapshot(JSON.parse(JSON.stringify(buildWorkspaceFile(snapshot, '/repo'))), null, '/repo')
  expect(restored.panels?.viewer.artifactId).toBeUndefined()
})
