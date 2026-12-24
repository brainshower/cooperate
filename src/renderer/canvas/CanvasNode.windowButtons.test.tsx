// Test Plan: window-top-declutter §4.2.4
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const node = readFileSync('src/renderer/canvas/CanvasNode.tsx', 'utf8')
const styles = node.match(/const CANVAS_STYLES = `([\s\S]*?)`/)![1]

test('T-I-018 hides only unfocused window buttons without changing the layout', () => {
  const style = document.createElement('style')
  style.textContent = '.test-control { width: 22px; opacity: 1; }' + styles
  const host = document.createElement('div')
  host.innerHTML = `<div data-node-id="window" data-node-active="false">
    <button class="test-control" data-window-button></button>
    <button class="test-control" data-owner-dot></button>
  </div>`
  document.head.append(style)
  document.body.append(host)
  try {
    const window = host.querySelector('[data-node-id]')!
    const control = host.querySelector('[data-window-button]')!
    const owner = host.querySelector('[data-owner-dot]')!
    expect(getComputedStyle(control).opacity).toBe('0')
    expect(getComputedStyle(control).pointerEvents).toBe('none')
    expect(getComputedStyle(control).display).not.toBe('none')
    expect(getComputedStyle(owner).opacity).toBe('1')
    const width = getComputedStyle(control).width

    window.setAttribute('data-node-active', 'true')
    expect(getComputedStyle(control).opacity).toBe('1')
    expect(getComputedStyle(control).pointerEvents).toBe('auto')
    expect(getComputedStyle(control).width).toBe(width)
    expect(width).toBe('22px')
  } finally {
    host.remove()
    style.remove()
  }
})

test('T-I-019 requests a mark only for a locked window while unfocused', () => {
  expect(node).toContain('node?.isPinned && !isFocused ? findFirstTabStack(layout) : null')
  expect(node).toContain('showLockMark={layoutNode.id === lockedTitleStack?.id}')
  expect(node).toContain("node?.isPinned ? t('canvas:node.controls.unlock')")
})
