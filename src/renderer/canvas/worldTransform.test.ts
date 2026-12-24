// @vitest-environment jsdom
// Test Plan: window-relations §4.5.2
import { expect, test } from 'vitest'
import { createWorldTransformDriver } from './worldTransform'
test('T-U-051 publishes zoom on direct relation layers and glows, never nested layers', () => {
  const world = document.createElement('div')
  world.innerHTML = '<svg data-relation-layer></svg><div data-relation-layer></div><div data-glow-for="a"></div><div><div data-relation-layer></div></div>'
  const driver = createWorldTransformDriver(() => world)
  driver.apply(0.45, { x: 30, y: 60 })
  expect(world.style.transform).toContain('scale(0.45)')
  for (const child of Array.from(world.children).slice(0, 3)) expect((child as HTMLElement).style.getPropertyValue('--zoom')).toBe('0.45')
  expect((world.lastElementChild!.firstElementChild as HTMLElement).style.getPropertyValue('--zoom')).toBe('')
  driver.dispose()
})
