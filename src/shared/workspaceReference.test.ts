// Workspace references — storage and resolution
// Test Plan: workspace-portability §2
import { test, expect } from 'vitest'
import { storeReference, resolveReference } from './workspaceReference'
import { formatLocator } from './runtimeLocator'

// Requirement: REQ-003: The app shall store internal references relative to the root and restore them for the destination.
test('T-U-901 stores relative paths and restores for the destination OS', () => {
  expect(storeReference('C:\\old', 'C:\\old\\café x\\a')).toBe('café x/a')
  expect(storeReference('/old', '/old')).toBe('.')
  expect(resolveReference('D:\\new', 'café x/a')).toBe('D:\\new\\café x\\a')
  const remote = (path: string) => formatLocator({ runtimeId: 'ssh-test', path })
  expect(resolveReference(remote('/new'), 'a b')).toBe(remote('/new/a b'))
  expect(storeReference(remote('/new'), remote('/new/a b'))).toBe('a b')
})

// Requirement: REQ-003: The app shall retain external paths and reject traversal.
test('T-U-902 preserves siblings and rejects escaping relative references', () => {
  expect(storeReference('/old', '/older/x')).toBe('/older/x')
  expect(resolveReference('/new', '../outside')).toBeUndefined()
  expect(resolveReference('/new', 'dir\\..\\..\\outside')).toBeUndefined()
})
