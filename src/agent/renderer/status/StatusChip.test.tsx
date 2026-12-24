// @vitest-environment jsdom
// Test Plan: window-top-declutter §4.1.2
import { XCircle } from '@phosphor-icons/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { StatusChip } from './StatusChip'

test('T-I-006 leads Failed with a filled X-circle and Closed · failed with a muted dot', () => {
  const chip = document.createElement('div')
  chip.innerHTML = renderToStaticMarkup(<StatusChip status="failed" />)
  const expectedIcon = document.createElement('div')
  expectedIcon.innerHTML = renderToStaticMarkup(<XCircle size={12} weight="fill" />)
  const mark = chip.firstElementChild?.firstElementChild
  expect(mark?.tagName).toBe('svg')
  expect(mark?.getAttribute('width')).toBe('12')
  expect(mark?.innerHTML).toBe(expectedIcon.firstElementChild?.innerHTML)
  expect(chip.textContent).toBe('Failed')

  chip.innerHTML = renderToStaticMarkup(<StatusChip status="closed" outcome="failed" />)
  const dot = chip.firstElementChild?.firstElementChild
  expect(dot?.tagName).toBe('SPAN')
  expect(dot?.getAttribute('style')).toContain('background:var(--text-muted)')
  expect(chip.textContent).toBe('Closed · failed')
})
