// @vitest-environment jsdom
// Test Plan: window-top-declutter §4.1.3
import { expect, test } from 'vitest'
import { t } from '../../shared/i18n'
import { fileManagerLabel } from './fileManagerLabel'

test('T-U-001 resolves each file-manager label', () => {
  expect(fileManagerLabel(t, 'darwin')).toBe('Reveal in Finder')
  expect(fileManagerLabel(t, 'win32')).toBe('Reveal in File Explorer')
  expect(fileManagerLabel(t, 'linux')).toBe('Open Containing Folder')
})

test('T-U-002 falls back to Linux and reads platform overrides at call time', () => {
  expect(fileManagerLabel(t, 'freebsd')).toBe('Open Containing Folder')
  const url = location.href
  try {
    history.replaceState(null, '', '?platform=win32')
    expect(fileManagerLabel(t)).toBe('Reveal in File Explorer')
    history.replaceState(null, '', '?platform=linux')
    expect(fileManagerLabel(t)).toBe('Open Containing Folder')
  } finally {
    history.replaceState(null, '', url)
  }
})
