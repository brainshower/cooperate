// @vitest-environment jsdom
import { afterEach, expect, vi, test } from 'vitest'
import { measurePanelFit, measurePanelOverflow } from './panelOverflow'

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function scrollArea({ width, height, gutter, scrollWidth, scrollHeight }: {
  width: number; height: number; gutter: number; scrollWidth: number; scrollHeight: number
}) {
  const element = document.createElement('div')
  element.style.overflowX = 'auto'
  element.style.overflowY = 'auto'
  const dimensions = {
    offsetWidth: width, offsetHeight: height, clientWidth: width - gutter,
    clientHeight: height - gutter, scrollWidth, scrollHeight,
  }
  for (const [key, value] of Object.entries(dimensions)) Object.defineProperty(element, key, { value })
  element.getBoundingClientRect = () => new DOMRect(0, 0, width, height)
  return element
}

test('measures the outer board and leaves the scrollbar inside a note alone', () => {
  vi.stubGlobal('innerWidth', 400)
  vi.stubGlobal('innerHeight', 300)
  const board = scrollArea({ width: 400, height: 245, gutter: 6, scrollWidth: 510, scrollHeight: 370 })
  const note = scrollArea({ width: 380, height: 200, gutter: 0, scrollWidth: 700, scrollHeight: 900 })
  board.append(note)
  document.body.append(board)
  const elements = vi.fn(() => [note, board, document.body])
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: elements })
  try {
    expect(measurePanelOverflow()).toStrictEqual({ width: 110, height: 125 })
  } finally {
    Reflect.deleteProperty(document, 'elementsFromPoint')
  }
})

test('frees one axis when the two scrollbars are causing each other', () => {
  const area = scrollArea({ width: 400, height: 245, gutter: 6, scrollWidth: 398, scrollHeight: 242 })
  area.setAttribute('data-fit-content', '')
  document.body.append(area)
  expect(measurePanelOverflow()).toStrictEqual({ width: 0, height: 3 })
  expect(measurePanelFit().fits).toBe(false)
})

test('checks the marked primary area without treating a nested scrollbar as overflow', () => {
  const area = scrollArea({ width: 400, height: 245, gutter: 0, scrollWidth: 400, scrollHeight: 245 })
  area.setAttribute('data-fit-content', '')
  area.append(scrollArea({ width: 320, height: 130, gutter: 0, scrollWidth: 320, scrollHeight: 260 }))
  document.body.append(area)
  expect(measurePanelFit()).toMatchObject({ fits: true, size: { width: 0, height: 0 } })
  area.style.overflowY = 'scroll'
  expect(measurePanelFit().fits).toBe(false)
})
