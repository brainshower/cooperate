// Floating Quick Chat — placement and drag surfaces
// @vitest-environment jsdom
// Test Plan: agent-ui-redesign §5.2
// NO-TRACE: Edge resizing extends the original corner-only behavior.
import { expect, test } from 'vitest'
import { placeQuickChat, canDrag, dragCursor, openAtPointer, type Frame } from './quickChatPlacement'

function open(frames: Frame[], height = 900, right = 500) {
  return placeQuickChat(frames, { width: 1200, height, right, buttonY: 100 })
}
// Requirement: REQ-034 AC2–AC4. The floating panel shall open beside its source window, stack with earlier panels, and overlap nearby windows when space is limited.
test('T-U-26.2.01 aligns with the button, stacks and overlaps a crowded window', () => {
  const [first] = open([])
  expect(first).toStrictEqual({ left:540, top:77, width:420, height:600 })
  expect(open([first], 1500)).toMatchObject([first,{left:540,top:707}])
  expect(open([],500,1000)[0]).toMatchObject({left:756, top:12, height:464})
})
// Requirement: REQ-034 AC3. When the stack cannot fit, Quick chat panels shall share the available height, then cascade.
test('T-U-26.2.23 shares then cascades, preserving manual and previously reduced frames', () => {
  const pair = open(open([]))
  expect(pair).toMatchObject([{top:12,height:417},{top:459,height:417}])
  expect(open(pair)).toMatchObject([...pair,{left:564,top:483,height:393}])
  const manual = {...pair[0],manual:true,top:40,height:320}
  expect(open([manual])[0]).toStrictEqual(manual)
  expect(open([pair[0]],1600)[0]).toStrictEqual(pair[0])
})
// Requirement: REQ-034 AC5. The title bar shall move the panel, with body text and controls retaining their own drag behavior.
test('T-U-26.2.02 offers dragging across the title bar and blank body space', () => {
  const panel = document.createElement('section')
  panel.dataset.quickFloating = 'chat'
  panel.innerHTML = '<header><span>Quick chat <span>· Agent 1</span></span><button><svg></svg></button></header><div></div><span>Reply</span><textarea></textarea><input><div data-resize></div>'
  const header = panel.querySelector('header')!
  const title = header.querySelector('span')!
  const subtitle = title.querySelector('span')!
  const closeIcon = header.querySelector('svg')!
  expect(canDrag(title, 1)).toBe(true)
  expect(dragCursor(header, 1, false)).toBe('grab')
  expect(dragCursor(subtitle, 1, false)).toBe('grab')
  expect(dragCursor(subtitle, 1, true)).toBe('grabbing')
  expect(canDrag(closeIcon, 1)).toBe(false)
  expect(dragCursor(closeIcon, 1, false)).toBe('')
  expect(Array.from(panel.children).slice(1).map(el => canDrag(el, 1))).toStrictEqual([true, false, false, false, false])
  Object.defineProperties(panel,{offsetWidth:{value:200},clientWidth:{value:185}})
  expect(canDrag(panel,190)).toBe(false)
})

const placed: Frame = { left: 540, top: 12, width: 420, height: 600 }
const area = (buttonY: number) => ({ width: 1200, height: 900, buttonX: 300, buttonY })
// Requirement: REQ-034: When a quick chat opens from the shortcut while its window's title bar is off screen and the pointer is over the canvas, the quick chat shall open 16px right of and below the pointer, within the screen; otherwise it shall open as before.
test.each([
  ['title bar above the screen: at the pointer', area(-200), { x: 400, y: 200 }, { ...placed, left: 416, top: 216 }],
  ['title bar below the screen: at the pointer', area(1000), { x: 400, y: 200 }, { ...placed, left: 416, top: 216 }],
  ['pointer near the bottom-right corner: moved in to stay on screen', area(-200), { x: 1150, y: 850 }, { ...placed, left: 756, top: 276 }],
  ['title bar on screen: beside the window as before', area(100), { x: 400, y: 300 }, placed],
  ['pointer off the canvas: as before', area(-200), { x: -40, y: 300 }, placed],
  ['no pointer known: as before', area(-200), undefined, placed],
])('T-U-26.2.30 %s', (_, where, pointer, expected) => {
  expect(openAtPointer(placed, where, pointer)).toStrictEqual(expected)
})

// Requirement: REQ-034. A floating chat edge shall indicate the axis it resizes.
test.each([
  ['left', 'ew-resize'], ['right', 'ew-resize'],
  ['top', 'ns-resize'], ['bottom', 'ns-resize'],
])('shows a resize cursor on the %s edge', (edge, cursor) => {
  const handle = document.createElement('div')
  handle.dataset.resize = edge
  expect(dragCursor(handle, 0, false)).toBe(cursor)
})
