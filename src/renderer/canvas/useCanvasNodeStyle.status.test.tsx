import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { useCanvasNodeStyle } from './useCanvasNodeStyle'
import { statusGlow } from './statusGlow'
test('T-U-056 composes selection, focus and status in order with pointer-transparent glow', () => {
  let shadow = ''; let pointer: unknown
  function Probe() {
    const { glowStyle } = useCanvasNodeStyle({ node: { origin: { x: 0, y: 0 }, size: { width: 300, height: 200 }, zOrder: 1 } as never,
      status: 'failed', isFocused: true, isSelected: true, isAnimatingLayout: false, chromeTint: null, isWholeNodeDragSource: false })
    shadow = String(glowStyle?.boxShadow); pointer = glowStyle?.pointerEvents
    return null
  }
  renderToStaticMarkup(<Probe />)
  expect(shadow.indexOf('var(--focus-blue)')).toBeLessThan(shadow.indexOf('rgba(255,255,255'))
  expect(shadow.endsWith(statusGlow('failed'))).toBe(true)
  expect(pointer).toBe('none')
})
test('T-U-057 removes obsolete activity outline and pulse implementation', () => {
  for (const file of ['src/renderer/canvas/CanvasNode.tsx', 'src/renderer/canvas/useCanvasNodeStyle.ts']) {
    expect(readFileSync(file, 'utf8')).not.toMatch(/activityOutline|pulseActivity|NodeActivityState/)
  }
})
test('T-U-070 CanvasNode does not subscribe to zoomLevel and useCanvasNodeStyle takes no zoom argument (REQ-024)', () => {
  const node = readFileSync('src/renderer/canvas/CanvasNode.tsx', 'utf8')
  expect(node).not.toMatch(/awaitZoom|state\.zoomLevel|s\.zoomLevel/)
  expect(readFileSync('src/renderer/canvas/useCanvasNodeStyle.ts', 'utf8')).not.toMatch(/zoom\?: number|statusGlow\(status, /)
  let calls = 0; let first: unknown
  function Probe() {
    const { glowStyle } = useCanvasNodeStyle({ node: { origin: { x: 0, y: 0 }, size: { width: 300, height: 200 }, zOrder: 1 } as never,
      status: 'working', isFocused: false, isSelected: false, isAnimatingLayout: false, chromeTint: null, isWholeNodeDragSource: false })
    calls++; first ??= glowStyle?.boxShadow
    return null
  }
  renderToStaticMarkup(<Probe />)
  expect(calls).toBe(1)
  expect(String(first)).toContain('calc(1px / var(--zoom, 1))')
})
test('REQ-024 part 2: the glow layer seeds its own --zoom from the render-time zoom', () => {
  let style: Record<string, unknown> | null = null
  function Probe() {
    const { glowStyle } = useCanvasNodeStyle({ node: { origin: { x: 0, y: 0 }, size: { width: 300, height: 200 }, zOrder: 1 } as never,
      status: 'working', zoomAtRender: 1.5, isFocused: false, isSelected: false, isAnimatingLayout: false, chromeTint: null, isWholeNodeDragSource: false })
    style = glowStyle as Record<string, unknown> | null
    return null
  }
  renderToStaticMarkup(<Probe />)
  expect(style!['--zoom']).toBe('1.5')
})
test('A-I-11 a window\'s style takes no input from Show Agent Activity; the worktree lens still dims as before (D-7)', () => {
  for (const file of ['src/renderer/canvas/CanvasNode.tsx', 'src/renderer/canvas/useCanvasNodeStyle.ts']) {
    expect(readFileSync(file, 'utf8')).not.toMatch(/relationDim|isDimmedByRelations|showRelatedStore/)
  }
  const styles: Array<ReturnType<typeof useCanvasNodeStyle>> = []
  function Probe({ worktreeDim }: { worktreeDim: boolean }) {
    styles.push(useCanvasNodeStyle({ node: { origin: { x: 0, y: 0 }, size: { width: 300, height: 200 }, zOrder: 1 } as never,
      status: 'working', isFocused: true, isSelected: true, isAnimatingLayout: false, chromeTint: null, isWholeNodeDragSource: false, worktreeDim }))
    return null
  }
  renderToStaticMarkup(<Probe worktreeDim={false} />)
  renderToStaticMarkup(<Probe worktreeDim />)
  const [plain, lensed] = styles
  expect(plain.containerStyle).toMatchObject({ opacity: 1 })
  expect(plain.containerStyle.filter).toBeUndefined()
  expect(lensed.containerStyle).toMatchObject({ opacity: 0.5, filter: 'saturate(0.4)' })
  expect(plain.glowStyle).toMatchObject({ opacity: 1 })
  expect(plain.glowStyle!.filter).toBeUndefined()
})
