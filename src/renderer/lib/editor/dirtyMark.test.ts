// T-U-23.3.21 (Always-On Server Fixes REQ-017, DGAP-017): the unsaved mark after an
// editor's title is this screen's own; the shared layout's title never carries it.
// Test Plan: always-on-server-fixes §4.6.7
import { describe, expect, it } from 'vitest'
import { ownEditorTitle, sharedEditorTitle, withDirtyMark, withoutDirtyMark } from './dirtyMark'

describe('T-U-23.3.21 the unsaved mark on an editor\'s title', () => {
  it('T-U-23.3.21 is added once and taken off whole', () => {
    expect(withDirtyMark('notes.txt')).toBe('notes.txt •')
    expect(withDirtyMark('notes.txt •')).toBe('notes.txt •')
    expect(withoutDirtyMark('notes.txt •')).toBe('notes.txt')
    expect(withoutDirtyMark('notes.txt')).toBe('notes.txt')
    expect(withoutDirtyMark('a • b.txt'), 'a dot inside the name stays').toBe('a • b.txt')
  })

  it('T-U-23.3.21 an editor shows its own state, whatever title it is given', () => {
    expect(ownEditorTitle({ type: 'editor', isDirty: true }, 'notes.txt')).toBe('notes.txt •')
    expect(ownEditorTitle({ type: 'editor', isDirty: false }, 'notes.txt •')).toBe('notes.txt')
    expect(sharedEditorTitle({ type: 'editor' }, 'notes.txt •')).toBe('notes.txt')
  })

  it('T-U-23.3.21 another panel\'s title is left as it is', () => {
    expect(ownEditorTitle({ type: 'terminal', isDirty: true }, 'Build •')).toBe('Build •')
    expect(sharedEditorTitle({ type: 'browser' }, 'Page •')).toBe('Page •')
  })
})
