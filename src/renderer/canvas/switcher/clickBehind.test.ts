// @vitest-environment jsdom
// Phase 13 REQ-021.5–7 — click-behind resolution.
// Test Plan: canvas-keyboard-navigation §4.6.4
import { describe, expect, it } from 'vitest'
import type { SwitcherItem } from '../../lib/canvas/switcherItems'
import { resolveClickBehind } from './clickBehind'

function dom(): { tabA: Element; tabB: Element; bodyN1: Element; bodyN2: Element; outline: Element; canvas: Element } {
  document.body.innerHTML = `
    <div data-canvas-container>
      <div data-node-id="n1">
        <div class="tabs"><span data-tab-panel-id="a">a</span><span data-tab-panel-id="b"><i>b</i></span></div>
        <div class="body"><p>content</p></div>
      </div>
      <div data-node-id="n2"><div class="body"><p>two</p></div></div>
      <div data-node-id="n3"><div class="body"><p>outline only</p></div></div>
    </div>`
  const q = (sel: string) => document.querySelector(sel)!
  return {
    tabA: q('[data-tab-panel-id="a"]'),
    tabB: q('[data-tab-panel-id="b"] i'),
    bodyN1: q('[data-node-id="n1"] .body p'),
    bodyN2: q('[data-node-id="n2"] .body p'),
    outline: q('[data-node-id="n3"] .body p'),
    canvas: q('[data-canvas-container]'),
  }
}

const items: SwitcherItem[] = [
  { key: 'p:x', kind: 'panel', panelId: 'x', nodeId: 'n2', stackId: 's2', indexInStack: 0 },
  { key: 'p:b', kind: 'panel', panelId: 'b', nodeId: 'n1', stackId: 's1', indexInStack: 1 },
  { key: 'p:a', kind: 'panel', panelId: 'a', nodeId: 'n1', stackId: 's1', indexInStack: 0 },
]

describe(resolveClickBehind, () => {
  it('T-U-075 a dock tab title gives that item; a window body gives the window\'s first listed item; a no-item window gives a plain activation; empty canvas stays open', () => {
    const d = dom()
    expect(resolveClickBehind([d.tabA], items)).toStrictEqual({ kind: 'commit', index: 2 })
    expect(resolveClickBehind([d.tabB], items)).toStrictEqual({ kind: 'commit', index: 1 })
    // n1's most-recently-used item is b (first in list order).
    expect(resolveClickBehind([d.bodyN1], items)).toStrictEqual({ kind: 'commit', index: 1 })
    expect(resolveClickBehind([d.bodyN2], items)).toStrictEqual({ kind: 'commit', index: 0 })
    expect(resolveClickBehind([d.outline], items)).toStrictEqual({ kind: 'activate', nodeId: 'n3' })
    expect(resolveClickBehind([d.canvas], items)).toStrictEqual({ kind: 'none' })
    expect(resolveClickBehind([], items)).toStrictEqual({ kind: 'none' })
    // elementsFromPoint order: an unrelated element over the node still resolves to the node beneath.
    const stray = document.createElement('span')
    expect(resolveClickBehind([stray, d.bodyN2], items)).toStrictEqual({ kind: 'commit', index: 0 })
  })
})
