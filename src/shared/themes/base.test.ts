import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { BASE_DARK, BASE_LIGHT } from './base'
import { clayLight } from './clayLight'
import { darkCold } from './darkCold'
import { oneLight } from './oneLight'
import { TOOL_MANIFEST } from '../toolManifest'
import tailwindConfig from '../../../tailwind.config'
test('T-U-5B.1.88 panel-map has one value in both palettes and the CSS mirror', () => {
  const token = TOOL_MANIFEST.map.brandToken
  expect(BASE_DARK[token]).toBe(TOOL_MANIFEST.map.brandColor)
  expect(BASE_LIGHT[token]).toBe(BASE_DARK[token])
  const css = readFileSync(new URL('../../renderer/styles/globals.css', import.meta.url), 'utf8')
  expect(css).toContain(`--${token}: ${BASE_DARK[token]};`)
})

test('text-on-accent is invariant in both palettes and the CSS mirror', () => {
  expect(BASE_DARK['text-on-accent']).toBe('#0e0e10')
  expect(BASE_LIGHT['text-on-accent']).toBe(BASE_DARK['text-on-accent'])
  const css = readFileSync(new URL('../../renderer/styles/globals.css', import.meta.url), 'utf8')
  expect(css).toContain('--text-on-accent: #0e0e10;')
})

test('resolves the search panel accent for each specified built-in theme', () => {
  expect(BASE_DARK['panel-search']).toBe('#b0568f')
  expect(BASE_LIGHT['panel-search']).toBe('#b03a86')
  expect(darkCold.app['panel-search']).toBe('#b566a0')
  expect(oneLight.app['panel-search']).toBe('#b03a86')
  expect(clayLight.app['panel-search']).toBe('#97486e')

  const css = readFileSync(new URL('../../renderer/styles/globals.css', import.meta.url), 'utf8')
  expect(css).toContain('--panel-search: #b0568f;')
})

test('T-U-043 resolves the context readout accent (--panel-context) for each specified built-in theme', () => {
  expect(BASE_DARK['panel-context']).toBe('#a8903e')
  expect(BASE_LIGHT['panel-context']).toBe('#8a7300')
  expect(darkCold.app['panel-context']).toBe('#b09a48')
  expect(clayLight.app['panel-context']).toBe('#7e6a1f')
  expect(oneLight.app['panel-context'] ?? BASE_LIGHT['panel-context']).toBe('#8a7300')
  const css = readFileSync(new URL('../../renderer/styles/globals.css', import.meta.url), 'utf8')
  expect(css).toContain('--panel-context: #a8903e;')
})

test('T-U-048 registers panel-outline in both base palettes', () => {
  expect(BASE_DARK['panel-outline']).toBe('#4a7ab0')
  expect(BASE_LIGHT['panel-outline']).toBe('#2b5fbf')
})

test('T-U-049 mirrors panel-outline into the root CSS variables', () => {
  const css = readFileSync(new URL('../../renderer/styles/globals.css', import.meta.url), 'utf8')
  expect(css).toContain(`--panel-outline: ${BASE_DARK['panel-outline']};`)
})

test('T-U-050 safelists the outline tab tint class', () => {
  expect(tailwindConfig.safelist).toContain('text-[var(--panel-outline)]')
})
