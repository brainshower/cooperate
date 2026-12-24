// @vitest-environment jsdom
// The world transform driver. REQ-020 (per-node layers during zoom, UF-3) is withdrawn.
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { createWorldTransformDriver, injectCanvasInteractingStyle, __resetCanvasStyleInjectionForTest } from './worldTransform'

let world: HTMLDivElement
beforeEach(() => { vi.useFakeTimers(); world = document.createElement('div'); document.body.append(world) })
afterEach(() => { world.remove(); vi.useRealTimers() })

test('REQ-020 withdrawn: a zoom promotes the world layer only — no node-level will-change rule and no zoom class', () => {
  __resetCanvasStyleInjectionForTest(); injectCanvasInteractingStyle()
  const css = [...document.head.querySelectorAll('style')].at(-1)!.textContent ?? ''
  expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/will-change/)
  const driver = createWorldTransformDriver(() => world)
  driver.apply(1, { x: 10, y: 0 })
  expect(world.style.willChange).toBe('transform')
  expect(world.style.transform).toBe('scale(1) translate(10px, 0px)')
  driver.apply(1.5, { x: 10, y: 0 })
  expect(world.className).toBe('')
  expect(world.style.getPropertyValue('--zoom')).toBe('') // REQ-024 part 2: --zoom lives on the glow layers, not the world
  driver.dispose()
})

test('INV-04: the world layer is de-promoted by the 150ms settle, and dispose clears the pending timer', () => {
  const driver = createWorldTransformDriver(() => world)
  driver.apply(1.5, { x: 0, y: 0 })
  vi.advanceTimersByTime(149)
  expect(world.style.willChange).toBe('transform')
  vi.advanceTimersByTime(1)
  expect(world.style.willChange).toBe('auto')
  driver.apply(2, { x: 0, y: 0 })
  driver.dispose()
  vi.advanceTimersByTime(200) // the pending timer was cleared; nothing throws
  expect(world.style.willChange).toBe('transform')
})

test('REQ-023 c2: no rule in the injected canvas stylesheet ends in *, *::before or *::after', () => {
  __resetCanvasStyleInjectionForTest(); injectCanvasInteractingStyle()
  const css = [...document.head.querySelectorAll('style')].at(-1)!.textContent ?? ''
  const selectors = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].flatMap(m => m[1].split(',').map(s => s.trim())).filter(Boolean)
  expect(selectors.length).toBeGreaterThan(10)
  for (const sel of selectors) expect(sel).not.toMatch(/\*(::before|::after)?$/)
})

test('REQ-023 c4: with the Hand tool, a focused editor and each element in it that sets its own cursor get grab', () => {
  __resetCanvasStyleInjectionForTest(); injectCanvasInteractingStyle()
  const sheet = [...document.styleSheets].at(-1)!
  const root = document.createElement('div')
  root.innerHTML = '<div data-node-id="n" data-node-active="true"><div data-editor-wheel-surface><div class="monaco-editor">'
    + '<div class="margin"><div class="line-numbers"></div><div class="codicon"></div></div><div class="view-lines"></div>'
    + '<div class="minimap"></div><div class="scrollbar"><div class="slider"></div></div></div><a></a></div></div>'
  world.append(root)
  const grabbed = (el: Element) => [...sheet.cssRules].some(r => r instanceof CSSStyleRule
    && r.style.getPropertyValue('cursor') === 'grab' && r.style.getPropertyPriority('cursor') === 'important' && el.matches(r.selectorText))
  const owners = ['[data-editor-wheel-surface]', '.view-lines', '.line-numbers', '.codicon', '.minimap', '.scrollbar', '.slider', 'a']
  root.className = 'canvas-tool-hand'
  for (const sel of owners) expect(grabbed(root.querySelector(sel)!), `${sel} shows grab`).toBe(true)
  // the normal pointer keeps the editor's own cursors
  root.className = ''
  for (const sel of owners) expect(grabbed(root.querySelector(sel)!), `${sel} keeps its cursor without the Hand tool`).toBe(false)
})

test('REQ-024 part 2: --zoom is written on the glow layers, never on the world element', () => {
  const glowA = document.createElement('div'); glowA.setAttribute('data-glow-for', 'a')
  const node = document.createElement('div'); node.setAttribute('data-node-id', 'a')
  const glowB = document.createElement('div'); glowB.setAttribute('data-glow-for', 'b')
  world.append(glowA, node, glowB)
  const driver = createWorldTransformDriver(() => world)
  driver.apply(1.5, { x: 0, y: 0 })
  expect(world.style.getPropertyValue('--zoom')).toBe('')
  expect(glowA.style.getPropertyValue('--zoom')).toBe('1.5')
  expect(glowB.style.getPropertyValue('--zoom')).toBe('1.5')
  expect(node.style.getPropertyValue('--zoom')).toBe('')
  driver.apply(0.5, { x: 3, y: 4 })
  expect(glowA.style.getPropertyValue('--zoom')).toBe('0.5')
  driver.dispose()
})

test('an outer canvas never writes --zoom on the glow layers of a canvas nested inside one of its nodes', () => {
  // outer world > node > (canvas panel) inner world > glow + node
  const outerGlow = document.createElement('div'); outerGlow.setAttribute('data-glow-for', 'outer-node')
  const outerNode = document.createElement('div'); outerNode.setAttribute('data-node-id', 'outer-node')
  const innerWorld = document.createElement('div')
  const innerGlow = document.createElement('div'); innerGlow.setAttribute('data-glow-for', 'inner-node')
  const innerNode = document.createElement('div'); innerNode.setAttribute('data-node-id', 'inner-node')
  innerWorld.append(innerGlow, innerNode); outerNode.append(innerWorld); world.append(outerGlow, outerNode)
  const inner = createWorldTransformDriver(() => innerWorld)
  const outer = createWorldTransformDriver(() => world)
  inner.apply(1, { x: 0, y: 0 })
  outer.apply(0.5, { x: 0, y: 0 })
  expect(innerGlow.style.getPropertyValue('--zoom')).toBe('1')
  expect(outerGlow.style.getPropertyValue('--zoom')).toBe('0.5')
  outer.apply(0.5, { x: 40, y: 0 }) // an outer pan
  expect(innerGlow.style.getPropertyValue('--zoom')).toBe('1')
  inner.apply(2, { x: 0, y: 0 })
  expect(innerGlow.style.getPropertyValue('--zoom')).toBe('2')
  expect(outerGlow.style.getPropertyValue('--zoom')).toBe('0.5')
  inner.dispose(); outer.dispose()
})
