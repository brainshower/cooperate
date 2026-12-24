import { expect, test } from 'vitest'
import type { TextItem } from 'pdfjs-dist/types/src/display/api'
import { columnText } from './pdfColumns'

test('PDF affiliation superscripts do not become part of the following word', () => {
  const item = (str: string, x: number, y: number, height: number, width: number): TextItem => ({
    str, dir: 'ltr', transform: [height, 0, 0, height, x, y], width, height, fontName: 'F1', hasEOL: false,
  })
  expect(columnText([item('1', 40, 706, 7, 4), item('Research Institute', 44, 700, 11, 95)], 'Research Institute'))
    .toBe('1 Research Institute')
})

test('line-end hyphens rejoin only soft breaks within a block', () => {
  const line = (str: string, y: number): TextItem => ({
    str, dir: 'ltr', transform: [10, 0, 0, 10, 40, y], width: str.length * 6, height: 10, fontName: 'F1', hasEOL: false,
  })
  const page = (...lines: string[]) => columnText(lines.map((str, row) => line(str, 700 - row * 14)))
  expect(page('keeps every col-', 'lection, safe.')).toBe('keeps every collection,\nsafe.')
  expect(page('the state-of-the-', 'art design')).toBe('the state-of-the-art\ndesign')
  expect(page('early Anglo-', 'Saxon verse')).toBeNull()
  expect(page('the HTTP-', 'based service')).toBe('the HTTP-based\nservice')
  expect(page('ranges from 10-', 'fold upward')).toBeNull()
  expect(page('set as well-known', 'here, and as well-', 'known there')).toBe('set as well-known\nhere, and as well-known\nthere')
  expect(page('a dangling dash -', 'stays apart')).toBeNull()
})

test('a soft break inside the last word of a hyphenated compound rejoins on document evidence', () => {
  const line = (str: string, y: number): TextItem => ({
    str, dir: 'ltr', transform: [10, 0, 0, 10, 40, y], width: str.length * 6, height: 10, fontName: 'F1', hasEOL: false,
  })
  const page = (...lines: string[]) => columnText(lines.map((str, row) => line(str, 700 - row * 14)))
  // `the` is a word of the document and `theart` is not: the hyphen is the author's.
  expect(page('the state-of-the-', 'art design')).toBe('the state-of-the-art\ndesign')
  // `level` is set whole elsewhere, so `lev-` / `el` is the typesetter's break.
  expect(page('one level up', 'kind of low-lev-', 'el structures')).toBe('one level up\nkind of low-level\nstructures')
  // `guided` is never set whole, but `guid` is no word of the document: a broken word, although `ed.` is one.
  expect(page('a guide to tactics, 2nd ed.', 'as counterexample-guid-', 'ed inductive synthesis')).toBe('a guide to tactics, 2nd ed.\nas counterexample-guided\ninductive synthesis')
  // Both halves are words of the document and `theart` is not: a real compound keeps its hyphen.
  expect(page('the art of the deal', 'a state-of-the-', 'art design')).toBe('the art of the deal\na state-of-the-art\ndesign')
})

test('a key/description table beside a gutter stays rows', () => {
  const cell = (str: string, x: number, y: number): TextItem => ({
    str, dir: 'ltr', transform: [10, 0, 0, 10, x, y], width: str.length * 6, height: 10, fontName: 'F1', hasEOL: false,
  })
  const rows = [['Beacon', 'Flashes twice every ten seconds.'], ['Buoy', 'Marks the northern channel edge.'],
    ['Daymark', 'Painted tower with no light fitted.'], ['Leading', 'Two lights kept in line to enter.']]
  expect(columnText(rows.flatMap(([key, description], row) => [cell(key, 40, 700 - row * 14), cell(description, 268, 700 - row * 14)]), ''))
    .toBe(rows.map(row => row.join(' ')).join('\n'))
})

test('a reported space under the geometric threshold is kept before a word, not before punctuation', () => {
  const item = (str: string, x: number, width: number, height = 10): TextItem => ({
    str, dir: 'ltr', transform: [10, 0, 0, 10, x, 700], width, height, fontName: 'F1', hasEOL: false,
  })
  expect(columnText([item('radio', 40, 30), item(' ', 70, 1, 0), item('beacon', 71, 36)], '')).toBe('radio beacon')
  expect(columnText([item('T', 40, 6), item(' ', 46, 1, 0), item('(A)', 47, 18)], '')).toBe('T(A)')
})

test('a raised citation marker after a word is set apart; an identifier on the baseline stays whole', () => {
  const item = (str: string, x: number, y: number, height: number, width: number): TextItem => ({
    str, dir: 'ltr', transform: [height, 0, 0, height, x, y], width, height, fontName: 'F1', hasEOL: false,
  })
  // Measured shape: the marker starts where the word ends, at 0.58x the size, 3pt up.
  expect(columnText([item('Electrum', 40, 171, 9.5, 38), item('20 ', 78, 174.2, 5.5, 7), item('extends Alloy', 85, 171, 9.5, 60)], ''))
    .toBe('Electrum 20 extends Alloy')
  expect(columnText([item('Yifan Shi', 40, 670.7, 11, 48), item('1,2', 88, 676, 6.6, 9)], '')).toBe('Yifan Shi 1,2')
  // Full size on the baseline, split into two runs by the PDF writer.
  expect(columnText([item('HTML', 40, 171, 9.5, 26), item('5', 66, 171, 9.5, 5)], '')).toBe('HTML5')
  // A subscript is small too, but lowered: `CO2` is one word.
  expect(columnText([item('CO', 40, 171, 9.5, 14), item('2', 54, 169, 5.5, 3)], '')).toBe('CO2')
})
