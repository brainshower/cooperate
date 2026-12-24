// @vitest-environment jsdom

import { parseDocumentHeadings } from './parseDocumentHeadings'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  findPreviewHeading,
  headingAtPreviewTop,
  navigatePreviewHeading,
  normaliseHeadingText,
  renderedHeadingOccurrence,
  renderedHeadingText,
  sourceLineForHeading,
} from './previewHeadingNavigation'

function model(text: string) {
  const lines = text.split('\n')
  return { getLineCount: () => lines.length, getLineContent: (line: number) => lines[line - 1] ?? '' }
}

function preview(): HTMLDivElement {
  const container = document.createElement('div')
  container.innerHTML = '<h1>Intro</h1><h2>Notes</h2><p>one</p><h2>Notes</h2><h5>Deep</h5><h6>Deepest</h6>'
  document.body.appendChild(container)
  Object.defineProperty(container, 'getBoundingClientRect', { configurable: true, value: () => ({ top: 100 }) })
  ;[80, 103, 140, 220, 300].forEach((top, index) => {
    Object.defineProperty(container.querySelectorAll('h1,h2,h5,h6')[index], 'getBoundingClientRect', { value: () => ({ top }) })
  })
  return container
}

describe('preview heading navigation', () => {
  beforeEach(() => { document.body.innerHTML = '' })

  it('T-I-045 matches rendered heading text and exact-text occurrence index', () => {
    const container = preview()
    const notes = container.querySelectorAll<HTMLElement>('h2')
    expect(findPreviewHeading(container, 'Notes', 1)).toBe(notes[1])
    expect(renderedHeadingOccurrence(container, notes[1])).toBe(1)
    expect(sourceLineForHeading(model('# Intro\n## Notes\nx\n## Notes'), 'Notes', 1)).toBe(4)

    container.innerHTML = '<h2>Set-up</h2><h2>Set up</h2>'
    const setUp = container.querySelectorAll<HTMLElement>('h2')[1]
    setUp.scrollIntoView = vi.fn()
    const editor = { setPosition: vi.fn(), revealLineInCenter: vi.fn() }
    const occurrence = renderedHeadingOccurrence(container, setUp)
    expect(occurrence).toBe(0)
    expect(sourceLineForHeading(model('## Set-up\n## Set up'), 'Set-up')).toBe(1)
    expect(sourceLineForHeading(model('## Set-up\n## Set up'), renderedHeadingText(setUp), occurrence)).toBe(2)
    expect(navigatePreviewHeading(container, model('## Set-up\n## Set up'), editor, 'Set up', occurrence)).toBe(setUp)
    expect(editor.setPosition).toHaveBeenCalledWith({ lineNumber: 2, column: 1 })
  })

  it.each([
    ['snake_case_name', '## snake_case_name'],
    ['other_field_id', '<h2>other_field_id</h2>'],
  ])('T-I-045 resolves %s in both navigation directions', (text, source) => {
    const container = document.createElement('div')
    container.innerHTML = `<h2>${text}</h2><h2>${text}</h2>`
    const headings = container.querySelectorAll<HTMLElement>('h2')
    const sourceModel = model(`${source}\nbody\n${source}`)
    expect(sourceLineForHeading(sourceModel, text)).toBe(1)
    expect(sourceLineForHeading(sourceModel, text, 1)).toBe(3)
    const parsedText = parseDocumentHeadings(sourceModel, 6)[1].text
    expect(findPreviewHeading(container, parsedText, 1)).toBe(headings[1])
    expect(renderedHeadingOccurrence(container, headings[1])).toBe(1)
    headings[1].scrollIntoView = vi.fn()
    const editor = { setPosition: vi.fn(), revealLineInCenter: vi.fn() }
    expect(navigatePreviewHeading(container, sourceModel, editor, parsedText, 1)).toBe(headings[1])
    expect(editor.setPosition).toHaveBeenCalledWith({ lineNumber: 3, column: 1 })
  })

  it('T-I-045 normalisation is idempotent even for nested formatting', () => {
    for (const text of ['snake_case_name', 'other_field_id', '*_nested_*', '[**link**](url)', 'Set-up', 'Set up']) {
      expect(normaliseHeadingText(normaliseHeadingText(text))).toBe(normaliseHeadingText(text))
    }
    expect(normaliseHeadingText('*_nested_*')).toBe('nested')
    expect(normaliseHeadingText('Set-up')).not.toBe(normaliseHeadingText('Set up'))
  })

  function navigationScenario() {
    const container = preview()
    const target = container.querySelectorAll<HTMLElement>('h2')[1]
    const order: string[] = []
    target.scrollIntoView = vi.fn(() => order.push('scroll'))
    const selection = window.getSelection()!
    vi.spyOn(selection, 'addRange').mockImplementation(() => { order.push('select') })
    const editor = {
      setPosition: vi.fn(() => order.push('cursor')),
      revealLineInCenter: vi.fn(() => order.push('reveal')),
    }
    const result = navigatePreviewHeading(container, model('# Intro\n## Notes\nx\n## Notes'), editor, 'Notes', 1)
    return { target, order, editor, result }
  }

  it('T-I-047 moves the source cursor to the preview heading line', () => {
    const { target, editor, result } = navigationScenario()
    expect(result).toBe(target)
    expect(editor.setPosition).toHaveBeenCalledWith({ lineNumber: 4, column: 1 })
  })

  it('T-I-048 reveals the preview heading source line', () => {
    const { editor } = navigationScenario()
    expect(editor.revealLineInCenter).toHaveBeenCalledWith(4)
  })

  it('T-I-049 orders preview scroll, selection, cursor and reveal', () => {
    const { order } = navigationScenario()
    expect(order).toStrictEqual(['scroll', 'select', 'cursor', 'reveal'])
  })

  it('T-I-053 no-ops safely when no rendered heading matches', () => {
    expect(() => navigatePreviewHeading(preview(), model('# Intro'), null, 'Missing')).not.toThrow()
    expect(navigatePreviewHeading(preview(), model('# Intro'), null, 'Missing')).toBeNull()
  })

  it('T-I-071 resolves the viewport-top heading for source carry-back', () => {
    const container = preview()
    expect(headingAtPreviewTop(container)).toBe(container.querySelectorAll('h2')[0])
  })

  it('T-I-074 counts a heading within tolerance as partially off the top', () => {
    const container = preview()
    expect(headingAtPreviewTop(container, 0)).toBe(container.querySelector('h1'))
    expect(headingAtPreviewTop(container)).toBe(container.querySelectorAll('h2')[0])
  })

  it('T-I-075 chooses the last heading at or above the viewport top', () => {
    const container = preview()
    expect(headingAtPreviewTop(container)).toBe(container.querySelectorAll('h2')[0])
  })

  it('T-I-076 is independent of pointer position', () => {
    const container = preview()
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 999, clientY: 999 }))
    expect(headingAtPreviewTop(container)).toBe(container.querySelectorAll('h2')[0])
  })

  it('T-I-073 returns no target above the first heading', () => {
    const container = preview()
    Object.defineProperty(container, 'getBoundingClientRect', { configurable: true, value: () => ({ top: 10 }) })
    expect(headingAtPreviewTop(container)).toBeNull()
  })

  it('T-I-077 maps an Outline jump and later viewport read to the same heading', () => {
    const container = preview()
    const target = findPreviewHeading(container, 'Notes', 1)!
    target.scrollIntoView = vi.fn()
    Object.defineProperty(container, 'getBoundingClientRect', { configurable: true, value: () => ({ top: 140 }) })
    expect(headingAtPreviewTop(container)).toBe(target)
    expect(sourceLineForHeading(model('# Intro\n## Notes\nx\n## Notes'), renderedHeadingText(target), renderedHeadingOccurrence(container, target))).toBe(4)
  })

  it('T-I-072 computes directly without an observer or scroll listener', () => {
    const source = headingAtPreviewTop.toString()
    expect(source).not.toContain('IntersectionObserver')
    expect(source).not.toContain('addEventListener')
  })

  it('T-I-078 reads preview carry-back with no Outline state', () => {
    expect(headingAtPreviewTop(preview())).toBeTruthy()
  })

  it('matches rendered link/code/image text to stripped source text', () => {
    const container = document.createElement('div')
    container.innerHTML = '<h2><a>Link</a> <code>code</code> <img alt="diagram"></h2>'
    const heading = container.querySelector<HTMLElement>('h2')!
    expect(renderedHeadingText(heading)).toBe('Link code diagram')
    expect(findPreviewHeading(container, 'Link code diagram')).toBe(heading)
    expect(sourceLineForHeading(model('## [Link](x) `code` ![diagram](d.png)'), renderedHeadingText(heading))).toBe(1)
  })
})
