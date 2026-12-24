import { describe, expect, it } from 'vitest'
import { defaultWorkspaceName, isDefaultWorkspaceName, LEGACY_DEFAULT_WORKSPACE_NAME } from './defaultTitles'

describe('default workspace name', () => {
  it('reads "Workspace"', () => {
    expect(defaultWorkspaceName()).toBe('Workspace')
  })

  it('is recognised by the stored marker, not by wording', () => {
    expect(isDefaultWorkspaceName({ name: 'Anything', nameIsDefault: true })).toBe(true)
    // A user who names a workspace "Workspace" keeps that name as their own.
    expect(isDefaultWorkspaceName({ name: 'Workspace', nameIsDefault: false })).toBe(false)
    expect(isDefaultWorkspaceName({ name: 'Notes', nameIsDefault: false })).toBe(false)
  })

  it('falls back to the legacy wording only for records saved without a marker', () => {
    expect(isDefaultWorkspaceName({ name: LEGACY_DEFAULT_WORKSPACE_NAME })).toBe(true)
    expect(isDefaultWorkspaceName({ name: 'Notes' })).toBe(false)
    expect(isDefaultWorkspaceName(undefined)).toBe(false)
  })
})
