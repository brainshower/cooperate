// Context menus — portable Electron accelerators for window and section actions.
// Test Plan: window-top-declutter §4.1.4
import { expect, test } from 'vitest'
import { accelerator } from './menuKeys'

// Requirement: REQ-004. Context menu hints shall use portable Electron accelerator syntax.
test('T-U-004 uses Electron accelerator syntax and portable command modifiers', () => {
  expect(accelerator('closePanel')).toBe('CmdOrCtrl+W')
  expect(accelerator('newTerminal')).toBe('CmdOrCtrl+T')
  expect(accelerator('newBrowser')).toBe('CmdOrCtrl+Shift+B')
  expect(accelerator('newEditor')).toBe('CmdOrCtrl+Shift+E')
  expect(accelerator('tidyUp')).toBe('CmdOrCtrl+G')
  expect(accelerator('fitSection')).toMatch(/^(?:CmdOrCtrl|Ctrl)\+Shift\+G$/)
})
