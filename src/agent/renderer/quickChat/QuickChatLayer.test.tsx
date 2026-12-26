// QuickChatLayer — dragging and closing the floating title bar
// Test Plan: agent-ui-redesign §4.7.2
// NO-TRACE: Edge resizing extends the original corner-only behavior.
import { fireEvent, queryByAttribute, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { QuickChatState } from '../../../shared/types'
import { QuickChatLayer } from './QuickChatLayer'

const chat = { chatId: 'floating-chat', offset: { x: 80, y: 100 }, size: { w: 420, h: 600 } }
let area: HTMLDivElement
let stack: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  area = document.createElement('div')
  area.dataset.canvasArea = ''
  stack = document.createElement('div')
  stack.dataset.nodeId = 'note'
  stack.innerHTML = '<button data-attach-chat></button>'
  area.append(stack)
  area.getBoundingClientRect = () => new DOMRect(0, 0, 1200, 900)
  document.body.append(area)
})

afterEach(() => area.remove())

function showFloatingChat() {
  const save = vi.fn<(chats: QuickChatState[]) => void>()
  const close = vi.fn<(id: string) => void>()
  render(<QuickChatLayer stack={stack} workspaceId="test" rootPath="/test"
    chats={[chat]} entries={[{ id: chat.chatId, title: 'Quick chat · Agent 1', status: 'done' }]} save={save} close={close} />)
  const panel = screen.getByRole('region', { name: 'Quick chat' })
  panel.setPointerCapture = () => {}
  panel.hasPointerCapture = () => false
  return { panel, save, close }
}

function pointer(target: HTMLElement, type: string, clientX: number, clientY: number, buttons = 0, pointerId = 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, buttons })
  Object.defineProperty(event, 'pointerId', { value: pointerId })
  fireEvent(target, event)
}

// Requirement: REQ-034: Dragging the title bar shall move the panel and save the dragged offset.
test('T-I-26.2.16 saves the new offset after dragging the subtitle', () => {
  const { panel, save } = showFloatingChat()

  pointer(screen.getByText('· Agent 1'), 'pointerdown', 150, 120)
  pointer(panel, 'pointerup', 190, 155)

  expect(save).toHaveBeenCalledExactlyOnceWith([{ ...chat, offset: { x: 120, y: 135 }, manual: true }])
})

// Requirement: REQ-034: The title bar close button shall retain its click behavior.
test('T-I-26.2.17 closes from the title bar without moving the panel', async () => {
  const { close, save } = showFloatingChat()

  await userEvent.click(screen.getByRole('button', { name: 'Close quick chat' }))

  expect(close).toHaveBeenCalledExactlyOnceWith(chat.chatId)
  expect(save).not.toHaveBeenCalled()
})

// Requirement: REQ-034: A matching release just after capture ends shall keep the displayed drop.
test('T-I-26.2.18 saves the displayed offset when capture ends before release', () => {
  const { panel, save } = showFloatingChat()

  pointer(screen.getByText('· Agent 1'), 'pointerdown', 150, 120, 1)
  pointer(panel, 'pointermove', 190, 155, 1)
  expect(panel).toHaveStyle({ left: '120px', top: '135px' })
  pointer(panel, 'lostpointercapture', 190, 155)
  pointer(area, 'pointerup', 240, 230, 0, 2)
  expect(save).not.toHaveBeenCalled()
  pointer(area, 'pointerup', 195, 160)
  pointer(area, 'pointerup', 195, 160)

  expect(save).toHaveBeenCalledExactlyOnceWith([{ ...chat, offset: { x: 120, y: 135 }, manual: true }])
})

// Requirement: REQ-034: A canceled drag shall leave the last saved offset in place.
test('T-I-26.2.19 cancels a pending drop when the pointer is canceled', () => {
  const { panel, save } = showFloatingChat()

  pointer(screen.getByText('· Agent 1'), 'pointerdown', 150, 120, 1)
  pointer(panel, 'pointermove', 190, 155, 1)
  pointer(panel, 'lostpointercapture', 190, 155)
  expect(panel).toHaveStyle({ left: '120px', top: '135px' })
  pointer(area, 'pointercancel', 190, 155)
  pointer(area, 'pointerup', 190, 155)

  expect(panel).toHaveStyle({ left: '80px', top: '100px' })
  expect(save).not.toHaveBeenCalled()
})

// Requirement: REQ-034. Edge resizing shall preserve the opposite edge, including at minimum size.
test.each([
  ['left', 200, 30, 200, 100, 300, 600],
  ['right', -200, 30, 80, 100, 300, 600],
  ['top', 30, 400, 80, 420, 420, 280],
  ['bottom', 30, -400, 80, 100, 420, 280],
] as const)('resizes from the %s edge down to the minimum', (edge, dx, dy, x, y, w, h) => {
  const { panel, save } = showFloatingChat()
  const handle = queryByAttribute('data-resize', panel, edge)
  expect(handle).toBeInTheDocument()

  pointer(handle!, 'pointerdown', 500, 500, 1)
  pointer(panel, 'pointermove', 500 + dx, 500 + dy, 1)
  expect(panel).toHaveStyle({ left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` })
  pointer(panel, 'pointerup', 500 + dx, 500 + dy)

  expect(save).toHaveBeenCalledExactlyOnceWith([{ ...chat, offset: { x, y }, size: { w, h }, manual: true }])
})
