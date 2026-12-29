// Reading column — text and composer widths across window sizes
// Test Plan: agent-ui-redesign §4.1
import { describe, expect, it, test } from 'vitest'
import { readingColumn, conversationWidth } from './readingColumn'

const widths = ['narrow', 'medium', 'wide'] as const
test('T-U-26.1.01 respects the column limits at each boundary and scales with text', () => {
  for (const [available, ...expected] of [
    [360,320,320,320], [583,480,480,480], [584,480,480,480],
    [679,480,575,575], [680,480,576,576], [807,480,576,703],
    [808,480,576,704], [1200,480,576,704],
  ]) {
    for (const scale of [1, 1.25]) {
      expect(widths.map(w => readingColumn(available * scale, 16 * scale, w).column))
        .toStrictEqual(expected.map(value => value * scale))
    }
  }
})

test('T-U-26.1.02 measures the flex space left by docked panes even on a zoomed canvas', () => {
  for (const zoom of [0.5, 2]) {
    const area = { clientWidth: 1200 - 240 - 320, getBoundingClientRect: () => ({ width: 640 * zoom }) }
    expect(readingColumn(conversationWidth(area), 16, 'medium').column).toBe(536)
  }
})

test('T-U-26.1.03 keeps the composer inside the side space on small screens', () => {
  for (const [available, expected] of [[300,260],[360,320],[650,546],[1000,576]]) {
    expect(readingColumn(available,16,'medium').composer).toBe(expected)
  }
})

test('T-U-26.1.04 offers only distinct widths', () => {
  for (const [available, count] of [[360,1],[584,1],[585,2],[650,2],[680,2],[681,3],[808,3]]) {
    expect(readingColumn(available, 16, 'medium').offered).toStrictEqual([...widths.slice(0,count), 'full'])
  }
})

// Requirement: REQ-002: When Full width is selected, the column, wide content and composer shall fill the space inside the responsive gutters.
describe('T-U-26.1.114 Full width fills the space inside the responsive gutters', () => {
  it.each([
    [390, 16, 20, 350],
    [550, 16, 35, 480],
    [1200, 16, 52, 1096],
    [1500, 20, 65, 1370],
  ])('fits a %ipx chat at %ipx text size', (available, fontSize, side, contentWidth) => {
    expect(readingColumn(available, fontSize, 'full')).toMatchObject({
      side, column: contentWidth, composer: contentWidth, fills: contentWidth,
    })
  })
})
