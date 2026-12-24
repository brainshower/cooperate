// @vitest-environment jsdom
// Editor and terminal font sizes: the terminal's "Default" is 13 px (a stored 0
// from older settings means that default), both sizes stay within 8-32 px, and
// the editor starts at 12 px.
import { describe, expect, it, vi, test } from 'vitest'

vi.mock(import('./terminalDom'), () => ({ forceWebglRepaint: vi.fn() }))

import {
  DEFAULT_TERMINAL_FONT_FAMILY,
  DEFAULT_TERMINAL_FONT_SIZE,
  getTerminalBaseFontSize,
  getTerminalFontFamily,
  resolveTerminalFontSize,
} from './terminalSettings'
import { registry, type RegistryEntry } from './registryState'
import { useSettingsStore } from '../../stores/settingsStore'
import { DEFAULT_SETTINGS } from '../../../shared/types'

describe('editor and terminal font sizes', () => {
  it('phase17 T-U-055 a stored terminal size of 0 reads as 13, sizes clamp to 8-32, editor default 12', () => {
    expect(DEFAULT_TERMINAL_FONT_SIZE).toBe(13)
    expect(DEFAULT_SETTINGS.terminalFontSize).toBe(13)
    expect(DEFAULT_SETTINGS.editorFontSize).toBe(12)

    expect(resolveTerminalFontSize(0)).toBe(13)
    const previous = useSettingsStore.getState().terminalFontSize
    try {
      useSettingsStore.setState({ terminalFontSize: 0 })
      expect(getTerminalBaseFontSize()).toBe(13)
    } finally {
      useSettingsStore.setState({ terminalFontSize: previous })
    }

    expect([8, 13, 20, 32].map(resolveTerminalFontSize)).toStrictEqual([8, 13, 20, 32])
    expect(resolveTerminalFontSize(7)).toBe(8)
    expect(resolveTerminalFontSize(33)).toBe(32)
    expect(resolveTerminalFontSize(-4)).toBe(13)
    expect(resolveTerminalFontSize(Number.NaN)).toBe(13)
  })
})

test('phase17 T-I-167 the chosen terminal font reaches new terminals and every live one, tab or canvas', () => {
  const previous = useSettingsStore.getState()
  const live = (id: string) => {
    const options = { fontFamily: DEFAULT_TERMINAL_FONT_FAMILY, fontSize: DEFAULT_TERMINAL_FONT_SIZE }
    registry.set(id, { terminal: { options } } as unknown as RegistryEntry)
    return options
  }
  const inTab = live('terminal-in-tab')
  const onCanvas = live('terminal-on-canvas')
  try {
    useSettingsStore.setState({ terminalFontFamily: 'JetBrains Mono', terminalFontSize: 18 })
    const chosen = `JetBrains Mono, ${DEFAULT_TERMINAL_FONT_FAMILY}`
    expect(getTerminalFontFamily()).toBe(chosen)
    expect(getTerminalBaseFontSize()).toBe(18)
    for (const options of [inTab, onCanvas]) expect(options).toStrictEqual({ fontFamily: chosen, fontSize: 18 })
  } finally {
    registry.delete('terminal-in-tab')
    registry.delete('terminal-on-canvas')
    useSettingsStore.setState({
      terminalFontFamily: previous.terminalFontFamily, terminalFontSize: previous.terminalFontSize,
    })
  }
})
