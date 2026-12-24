// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkdownPreview } from './MarkdownPreview'
import { formatDate, frontMatterEntries } from './MarkdownFrontMatter'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('Markdown preview front matter', () => {
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const render = (content: string, onLinkClick?: (href: string | null) => void) =>
    act(() => root.render(<MarkdownPreview content={content} onLinkClick={onLinkClick} />))
  const details = () => host.querySelector('details[data-front-matter]') as HTMLDetailsElement | null
  /** Each top-level key with its value's text, in order. */
  const rows = () => {
    const list = details()!.querySelector('dl')!
    return Array.from(list.children).reduce<Array<[string, string]>>((pairs, child, index, all) => {
      if (child.tagName === 'DT') pairs.push([child.textContent ?? '', all[index + 1]?.textContent ?? ''])
      return pairs
    }, [])
  }

  it('starts collapsed, opens on click, and leaves the body and its links working', () => {
    const onLinkClick = vi.fn()
    render('---\r\nname: example\r\n---\r\n# Body\r\n[Link](other.md)', onLinkClick)
    expect(details()!.open).toBe(false)
    expect(details()!.querySelector('summary')?.textContent).toBe('Front matter')
    act(() => details()!.querySelector('summary')!.click())
    expect(details()!.open).toBe(true)
    expect(host.querySelector('h1')?.textContent).toBe('Body')
    act(() => (host.querySelector('.prose-markdown > a, h1 ~ * a, p a') as HTMLElement).click())
    expect(onLinkClick).toHaveBeenCalledWith('other.md')
  })

  it('shows a skill as keys and values, with a folded description as one paragraph', () => {
    render('---\nname: design-sense\ndescription: >-\n  Design judgment for frontend\n  interfaces: assessing and critiquing.\n---\n# Design sense')
    expect(rows()).toStrictEqual([
      ['name', 'design-sense'],
      ['description', 'Design judgment for frontend interfaces: assessing and critiquing.'],
    ])
    expect(details()!.querySelector('pre')).toBeNull()
  })

  it('turns document paths and web addresses into links that go through the preview link handler', () => {
    const onLinkClick = vi.fn()
    render('---\nresearch_doc: ./Phase 22 Research.md\nhome: https://example.com/docs\n---\nText', onLinkClick)
    const links = Array.from(details()!.querySelectorAll('a'))
    expect(links.map(link => link.textContent)).toStrictEqual(['Phase 22 Research.md', 'https://example.com/docs'])
    act(() => links[0].click())
    expect(onLinkClick).toHaveBeenLastCalledWith('./Phase 22 Research.md')
    act(() => links[1].click())
    expect(onLinkClick).toHaveBeenLastCalledWith('https://example.com/docs')
  })

  it('shows empty values as a dash and keeps an inline comment beside the value', () => {
    render("---\nbuild_spec: null   # this phase has no Frontend Build Spec\ndepends_on: []\npoc_path: ''\nparent:\nextra: {}\n---\nText")
    expect(rows()).toStrictEqual([
      ['build_spec', '—this phase has no Frontend Build Spec'],
      ['depends_on', '—'],
      ['poc_path', '—'],
      ['parent', '—'],
      ['extra', '—'],
    ])
    expect(details()!.querySelector('[aria-label="Empty"]')).not.toBeNull()
  })

  it('shows lists of words as chips and ids and paths in monospace', () => {
    render('---\nid: note_5a17c0\ncodebase_root: /Users/someone/project\ntags: [pricing, books]\npinned: false\nphase: 22\n---\nText')
    const chips = Array.from(details()!.querySelectorAll('dd .rounded-full')).map(chip => chip.textContent)
    expect(chips).toStrictEqual(['pricing', 'books'])
    const mono = Array.from(details()!.querySelectorAll('dd .font-mono')).map(node => node.textContent)
    expect(mono).toStrictEqual(['note_5a17c0', '/Users/someone/project'])
    expect(rows().slice(3)).toStrictEqual([['pinned', 'false'], ['phase', '22']])
  })

  it('shows dates in a readable form and keeps the written value on hover', () => {
    render('---\ncreated_at: 2026-09-16T07:39:33.894Z\nlast_updated: 2026-11-24\n---\nText')
    const dated = Array.from(details()!.querySelectorAll('dd [title]'))
    expect(dated.map(node => node.getAttribute('title'))).toStrictEqual(['2026-09-16T07:39:33.894Z', '2026-11-24'])
    expect(dated[1].textContent).toBe(formatDate('2026-11-24'))
    expect(dated[1].textContent).not.toBe('2026-11-24')
  })

  it('indents one level of nesting, shows deeper levels on one line, and lists of settings as cards', () => {
    render([
      '---',
      'metadata:',
      '  version: 1.4.0',
      '  limits:',
      '    max_turns: 12',
      '    timeout_s: 600',
      'hooks:',
      '  - event: PreToolUse',
      '    command: ./scripts/check.sh',
      '  - event: Stop',
      'notes: |',
      '  Keep findings short.',
      '  One finding per bug.',
      '---',
      'Text',
    ].join('\n'))
    const groups = details()!.querySelectorAll('dd dl')
    expect(groups).toHaveLength(3)
    expect(groups[0].textContent).toBe('version1.4.0limitsmax_turns: 12 · timeout_s: 600')
    const cards = details()!.querySelectorAll('[data-front-matter-item]')
    expect(Array.from(cards).map(card => card.textContent)).toStrictEqual(['eventPreToolUsecommand./scripts/check.sh', 'eventStop'])
    const notes = Array.from(details()!.querySelectorAll('dd .whitespace-pre-line'))
    expect(notes.map(node => node.textContent)).toStrictEqual(['Keep findings short.\nOne finding per bug.'])
  })

  it('follows YAML anchors', () => {
    render('---\nbase: &b\n  owner: platform\ncopy: *b\n---\nText')
    expect(rows()).toStrictEqual([['base', 'ownerplatform'], ['copy', 'ownerplatform']])
  })

  it.each([
    ['an unclosed quote', 'title: "Pricing notes\ntags: [a, b'],
    ['a list at the top', '- one\n- two'],
    ['a single value', 'just text'],
    ['a tab-indented block', 'a:\n\tb: 1'],
  ])('shows YAML that is not a set of keys as written: %s', (_label, yaml) => {
    render(`---\n${yaml}\n---\nText`)
    expect(details()!.querySelector('dl')).toBeNull()
    expect(details()!.querySelector('pre')?.textContent).toBe(yaml)
  })

  it('shows nothing for empty front matter', () => {
    render('---\n\n---\n# Body')
    expect(details()).toBeNull()
    expect(host.querySelector('h1')?.textContent).toBe('Body')
  })

  it('keeps every key in file order, even a repeated one', () => {
    expect(frontMatterEntries('b: 1\na: 2\nb: 3')?.map(entry => entry.key)).toStrictEqual(['b', 'a', 'b'])
  })

  it('does not treat prose or impossible dates as links or dates', () => {
    const entries = frontMatterEntries('summary: "See the notes: they live in a.md"\nwhen: 2026-02-31\nversion: 1.4.0')!
    expect(entries.map(entry => entry.value.kind)).toStrictEqual(['text', 'text', 'text'])
  })

  it.each(['---\ntitle: unclosed\n# Body', 'Text\n---\nmore', '---\n# Heading\n---'])('leaves ordinary Markdown alone: %s', content => {
    render(content)
    expect(host.querySelector('details')).toBeNull()
  })
})
