// @vitest-environment jsdom
// REQ-023 (Research §7.8): no document-wide style recalculation at the gesture boundary.
// Test Plan: ui-performance §4.6.1
import { afterEach, expect, vi, test } from 'vitest'
import { pinDocumentCursor, PINNED_CURSOR_CLASS, PINNED_CURSORS, cursorClass, __pinnedCursorRulesForTest } from './pinDocumentCursor'
import { bodyClassRefCount } from './bodyClassRefcount'

afterEach(() => { document.body.className = '' })

test('T-U-067 a gesture appends and removes no stylesheet; the rules were installed once at module load and are activated by a body class', () => {
  const stylesBefore = document.head.querySelectorAll('style').length
  expect(stylesBefore).toBeGreaterThanOrEqual(1)
  const append = vi.spyOn(document.head, 'appendChild'); const remove = vi.spyOn(Element.prototype, 'remove')
  const unpin = pinDocumentCursor('ew-resize', 'test')
  expect(document.body.classList.contains(cursorClass('ew-resize'))).toBe(true)
  expect(document.body.classList.contains('canvas-interacting')).toBe(true)
  // a known cursor is a class, never an inline style or custom property on <body> (both are inherited-value changes)
  expect(document.body.style.getPropertyValue('--cate-pinned-cursor')).toBe('')
  expect(document.body.style.cursor).toBe('')
  expect(document.head.querySelectorAll('style')).toHaveLength(stylesBefore)
  unpin(); unpin()
  expect(document.body.classList.contains(cursorClass('ew-resize'))).toBe(false)
  expect(bodyClassRefCount('canvas-interacting')).toBe(0)
  expect(document.head.querySelectorAll('style')).toHaveLength(stylesBefore)
  expect(append).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled()
  append.mockRestore(); remove.mockRestore()
  // Two overlapping pins (dock handle + node edge) each hold their own class until released.
  const a = pinDocumentCursor('col-resize', 'a'); const b = pinDocumentCursor('row-resize', 'b')
  a(); expect(document.body.classList.contains(cursorClass('col-resize'))).toBe(false); expect(document.body.classList.contains(cursorClass('row-resize'))).toBe(true)
  b(); expect(document.body.classList.contains(cursorClass('row-resize'))).toBe(false)
  // an unknown cursor uses the generic class + variable fallback
  const c = pinDocumentCursor('crosshair', 'c')
  expect(document.body.classList.contains(PINNED_CURSOR_CLASS)).toBe(true)
  expect(document.body.style.getPropertyValue('--cate-pinned-cursor')).toBe('crosshair')
  c(); expect(document.body.style.getPropertyValue('--cate-pinned-cursor')).toBe('')
  expect(PINNED_CURSORS).toContain('nwse-resize')
})

test('T-U-068 no installed rule has a selector ending in *, *::before or *::after; coercion targets only the enumerated set', () => {
  const rules = __pinnedCursorRulesForTest()
  const selectors = [...rules.matchAll(/([^{}]+)\{/g)].flatMap(m => m[1].split(',').map(s => s.trim())).filter(Boolean)
  expect(selectors.length).toBeGreaterThan(0)
  for (const sel of selectors) expect(sel).not.toMatch(/\*(::before|::after)?$/)
  for (const sel of selectors) expect(sel).toMatch(/^(body\.(canvas-interacting\.)?cate-cursor-[a-z-]+( (\.xterm|\.xterm-screen|\.monaco-editor|iframe|webview|\[data-cate-cursor-shield\]))?|\[data-cate-cursor-shield\])$/)
})

test('one full-window shield, installed once, is shown only while a cursor is pinned and carries that cursor', () => {
  const shields = () => document.body.querySelectorAll('[data-cate-cursor-shield]')
  const unpinA = pinDocumentCursor('ew-resize', 'a')
  expect(shields()).toHaveLength(1)
  const rules = __pinnedCursorRulesForTest().replace(/\s+/g, ' ')
  expect(rules).toContain('[data-cate-cursor-shield] { display: none; position: fixed; inset: 0;')
  // shown only while the gesture lock is ALSO held, so clearing the lock always hides it
  expect(rules).toMatch(/body\.canvas-interacting\.cate-cursor-ew-resize \[data-cate-cursor-shield\](,| \{ display: block; \})/)
  expect(rules.match(/([^{}]+)\{ display: block; \}/)![1].split(',').every((sel) => sel.trim().startsWith('body.canvas-interacting.'))).toBe(true)
  expect(rules).toMatch(/body\.cate-cursor-ew-resize \[data-cate-cursor-shield\] \{ cursor: ew-resize !important; \}/)
  const append = vi.spyOn(document.body, 'appendChild')
  const unpinB = pinDocumentCursor('ns-resize', 'b')
  expect(append).not.toHaveBeenCalled() // a gesture adds no element
  expect(shields()).toHaveLength(1)
  unpinA(); unpinB(); append.mockRestore()
  expect(shields()).toHaveLength(1)
  expect([...document.body.classList].some((c) => c.startsWith('cate-cursor-'))).toBe(false)
})

test('a release on the shield is handed on: mouseup to the element beneath it, click to the common ancestor of press and release', () => {
  const world = document.createElement('div'); const handle = document.createElement('div'); const content = document.createElement('div')
  world.append(handle, content); document.body.appendChild(world)
  const unpin = pinDocumentCursor('ew-resize', 'test')
  const shield = document.body.querySelector('[data-cate-cursor-shield]') as HTMLElement
  const original = document.elementsFromPoint
  document.elementsFromPoint = () => [shield, content, world, document.body]
  const seen: string[] = []
  const name = (t: EventTarget | null) => t === shield ? 'shield' : t === content ? 'content' : t === world ? 'world' : t === handle ? 'handle' : t === document.body ? 'body' : 'other'
  const log = (e: Event) => seen.push(`${e.type}:${name(e.target)}`)
  world.addEventListener('mouseup', log); world.addEventListener('click', log)
  const bodyClicks: Event[] = []; const onBody = (e: Event) => bodyClicks.push(e); document.body.addEventListener('click', onBody)
  try {
    handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1, clientX: 5, clientY: 5 }))
    shield.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 40, clientY: 5 }))
    unpin()
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, clientX: 40, clientY: 5 })) // what the browser synthesises
    expect(seen).toStrictEqual(['mouseup:content', 'click:world'])
    // the click on <body> itself is not delivered; the handed-on click bubbles through it once
    expect(bodyClicks.map((e) => name(e.target))).toStrictEqual(['world'])
    // an ordinary click on <body> afterwards is untouched
    seen.length = 0; bodyClicks.length = 0
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(bodyClicks.map((e) => name(e.target))).toStrictEqual(['body']); expect(seen).toStrictEqual([])
  } finally { document.elementsFromPoint = original; document.body.removeEventListener('click', onBody); world.remove() }
})

test('pointerup, a dblclick after a handed-on click, and a second button pressed mid-gesture reach what they reached before the shield', () => {
  const world = document.createElement('div'); const handle = document.createElement('div'); const content = document.createElement('div')
  world.append(handle, content); document.body.appendChild(world)
  const shield = document.body.querySelector('[data-cate-cursor-shield]') as HTMLElement
  const original = document.elementsFromPoint
  const seen: string[] = []
  const name = (t: EventTarget | null) => t === shield ? 'shield' : t === content ? 'content' : t === world ? 'world' : t === handle ? 'handle' : t === document.body ? 'body' : 'other'
  const types = ['pointerup', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu']
  const log = (e: Event) => seen.push(`${e.type}:${name(e.target)}`)
  for (const t of types) document.addEventListener(t, log)
  const Pointer = (globalThis.PointerEvent ?? MouseEvent) as typeof MouseEvent
  try {
    // a double click on a handle: each press starts a gesture, so each release lands on the shield
    document.elementsFromPoint = () => [shield, handle, world, document.body]
    for (const detail of [1, 2]) {
      handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1, detail }))
      const unpin = pinDocumentCursor('col-resize', 'test')
      shield.dispatchEvent(new Pointer('pointerup', { bubbles: true, button: 0 }))
      shield.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, detail }))
      unpin()
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail }))
    }
    document.body.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0, detail: 2 }))
    expect(seen).toStrictEqual([
      'mousedown:handle', 'pointerup:handle', 'mouseup:handle', 'click:handle',
      'mousedown:handle', 'pointerup:handle', 'mouseup:handle', 'click:handle', 'dblclick:handle',
    ])
    // a middle press and release during a left-button gesture: the press is not the shield's, and neither is its auxclick
    seen.length = 0
    document.elementsFromPoint = () => [shield, content, world, document.body]
    handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1 }))
    const unpin = pinDocumentCursor('col-resize', 'test')
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1, buttons: 5 })
    shield.dispatchEvent(down)
    expect(down.defaultPrevented, 'no focus change or selection starts on the shield').toBe(true)
    shield.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 1, buttons: 1 }))
    shield.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    shield.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 }))
    unpin()
    expect(seen).toStrictEqual(['mousedown:handle', 'mousedown:content', 'mouseup:content', 'auxclick:content', 'contextmenu:content'])
    // an ordinary dblclick on <body> is untouched
    seen.length = 0
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    document.body.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0 }))
    expect(seen).toStrictEqual(['mousedown:body', 'dblclick:body'])
  } finally { document.elementsFromPoint = original; for (const t of types) document.removeEventListener(t, log); world.remove() }
})

test('a click goes to the ancestor of the release and the latest press of any button; a press on the shield makes the focus change it makes beneath', () => {
  const world = document.createElement('div'); const handle = document.createElement('div'); const content = document.createElement('div')
  const field = document.createElement('input'); const focusable = document.createElement('div'); focusable.tabIndex = 0; const inner = document.createElement('span')
  focusable.appendChild(inner); world.append(handle, content, field, focusable); document.body.appendChild(world)
  const shield = document.body.querySelector('[data-cate-cursor-shield]') as HTMLElement
  const original = document.elementsFromPoint
  const clicks: EventTarget[] = []
  const onClick = (e: Event) => clicks.push(e.target!)
  document.addEventListener('click', onClick)
  try {
    // a middle press held across the left release: the click names the middle press's target, as Chromium's does
    document.elementsFromPoint = () => [shield, content, world, document.body]
    handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, buttons: 1 }))
    let unpin = pinDocumentCursor('col-resize', 'test')
    shield.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1, buttons: 5 }))
    shield.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, buttons: 4 }))
    unpin()
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
    expect(clicks).toStrictEqual([content])
    // a right press over a non-focusable element: focus leaves, as a press there does
    field.focus(); expect(document.activeElement).toBe(field)
    unpin = pinDocumentCursor('col-resize', 'test')
    const right = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2, buttons: 3 })
    shield.dispatchEvent(right)
    expect(right.defaultPrevented, 'the shield\'s own default is cancelled').toBe(true)
    expect(document.activeElement).toBe(document.body)
    // a right press over a focusable ancestor focuses it
    document.elementsFromPoint = () => [shield, inner, focusable, world, document.body]
    shield.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2, buttons: 3 }))
    expect(document.activeElement).toBe(focusable)
    // a middle press moves no focus
    field.focus()
    shield.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1, buttons: 5 }))
    expect(document.activeElement).toBe(field)
    // a press whose copy is cancelled beneath makes no focus change, as a cancelled press does not
    const cancel = (e: Event) => e.preventDefault()
    inner.addEventListener('mousedown', cancel)
    shield.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2, buttons: 3 }))
    expect(document.activeElement).toBe(field)
    inner.removeEventListener('mousedown', cancel)
    unpin()
  } finally { document.elementsFromPoint = original; document.removeEventListener('click', onClick); world.remove() }
})
