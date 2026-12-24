// Test Plan: external-tools §4.6.1
import { expect, test } from 'vitest'
import { toolIcon } from '../../ui/toolIcon'

test('T-U-21b.2.02 prefers a shipped brand mark, then a published icon, then initials', () => {
  const icon = 'https://tool.example.invalid/icon.png'
  expect(toolIcon({ service: 'Figma', toolId: 'figma', icon })).toStrictEqual({ kind: 'brand', value: 'figma' })
  expect(toolIcon({ service: 'Demo Tool', toolId: 'demo', icon })).toStrictEqual({ kind: 'server', value: icon })
  expect(toolIcon({ service: 'Demo Tool', toolId: 'demo' })).toStrictEqual({ kind: 'initials', value: 'DT' })
})
