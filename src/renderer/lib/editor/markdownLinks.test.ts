import { describe, expect, it } from 'vitest'
import { headingForSlug, markdownLinkAction } from './markdownLinks'
import type { DocumentHeading } from './parseDocumentHeadings'

const SOURCE = '/work/repo/docs/guide/intro.md'
const ROOT = '/work/repo'

describe('markdownLinkAction: web and in-page links', () => {
  it('opens http and https links in the browser', () => {
    expect(markdownLinkAction('https://example.com/a?b=1#c', SOURCE, ROOT)).toStrictEqual({ kind: 'external', url: 'https://example.com/a?b=1#c' })
    expect(markdownLinkAction('  HTTP://example.com  ', SOURCE, ROOT)).toStrictEqual({ kind: 'external', url: 'HTTP://example.com' })
  })

  it('scrolls to a heading in the same file, matching GitHub slugs case-insensitively', () => {
    expect(markdownLinkAction('#getting-started', SOURCE, ROOT)).toStrictEqual({ kind: 'heading', slug: 'getting-started' })
    expect(markdownLinkAction('#Getting-Started', SOURCE, ROOT)).toStrictEqual({ kind: 'heading', slug: 'getting-started' })
    expect(markdownLinkAction('#caf%C3%A9', SOURCE, ROOT)).toStrictEqual({ kind: 'heading', slug: 'café' })
  })

  it.each([
    [null], [undefined], [''], ['   '], ['#'],
    ['mailto:sam@example.com'], ['javascript:alert(1)'], ['file:///etc/hosts'],
    ['ftp://example.com/x'], ['//cdn.example.com/x.js'], ['?only=query'],
  ])('does nothing for %s', (href) => {
    expect(markdownLinkAction(href, SOURCE, ROOT)).toStrictEqual({ kind: 'none' })
  })
})

describe('markdownLinkAction: links to files', () => {
  const candidates = (href: string, source = SOURCE, root: string | undefined = ROOT) => {
    const action = markdownLinkAction(href, source, root)
    return action.kind === 'file' ? action.candidates : action
  }

  it('resolves relative links from the Markdown file’s folder', () => {
    expect(candidates('setup.md')).toStrictEqual(['/work/repo/docs/guide/setup.md'])
    expect(candidates('./setup.md')).toStrictEqual(['/work/repo/docs/guide/setup.md'])
    expect(candidates('../api/index.md')).toStrictEqual(['/work/repo/docs/api/index.md'])
    expect(candidates('../../src/app.ts')).toStrictEqual(['/work/repo/src/app.ts'])
    expect(candidates('images/')).toStrictEqual(['/work/repo/docs/guide/images'])
  })

  it('never climbs above the filesystem root', () => {
    expect(candidates('../../../../../../etc/hosts')).toStrictEqual(['/etc/hosts'])
  })

  it('decodes encoded characters and drops a query string', () => {
    expect(candidates('Design%20Brief.md?raw=1')).toStrictEqual(['/work/repo/docs/guide/Design Brief.md'])
    expect(candidates('Design Brief.md')).toStrictEqual(['/work/repo/docs/guide/Design Brief.md'])
  })

  it('tries a leading-slash link from the workspace root first, then as an absolute path', () => {
    expect(candidates('/docs/spec.md')).toStrictEqual(['/work/repo/docs/spec.md', '/docs/spec.md'])
    expect(candidates('/work/repo/README.md')).toStrictEqual(['/work/repo/work/repo/README.md', '/work/repo/README.md'])
    expect(markdownLinkAction('/docs/spec.md', SOURCE)).toStrictEqual({ kind: 'file', candidates: ['/docs/spec.md'] })
  })

  it('carries a heading or a GitHub line anchor to jump to after opening', () => {
    expect(markdownLinkAction('spec.md#Scope-and-Goals', SOURCE, ROOT)).toStrictEqual({
      kind: 'file', candidates: ['/work/repo/docs/guide/spec.md'], jump: { heading: 'scope-and-goals' },
    })
    expect(markdownLinkAction('../../src/app.ts#L42', SOURCE, ROOT)).toMatchObject({ jump: { line: 42 } })
    expect(markdownLinkAction('../../src/app.ts#L10-L20', SOURCE, ROOT)).toMatchObject({ jump: { line: 10 } })
    expect(markdownLinkAction('spec.md#', SOURCE, ROOT)).not.toHaveProperty('jump')
  })

  it('keeps a remote file on its runtime', () => {
    const remote = 'cooperate-runtime://box-1/home/sam/proj/docs/intro.md'
    expect(candidates('../README.md', remote, 'cooperate-runtime://box-1/home/sam/proj'))
      .toStrictEqual(['cooperate-runtime://box-1/home/sam/proj/README.md'])
    expect(candidates('my notes.md', remote)).toStrictEqual(['cooperate-runtime://box-1/home/sam/proj/docs/my%20notes.md'])
  })

  it('handles Windows paths', () => {
    expect(candidates('..\\api\\index.md', 'C:\\repo\\docs\\intro.md', 'C:\\repo')).toStrictEqual(['C:\\repo\\api\\index.md'])
    expect(candidates('C:/other/notes.md', 'C:\\repo\\docs\\intro.md')).toStrictEqual(['C:\\other\\notes.md'])
  })
})

describe(headingForSlug, () => {
  const headings: DocumentHeading[] = [
    { line: 1, level: 1, text: 'Overview' },
    { line: 5, level: 2, text: 'Set **up**' },
    { line: 9, level: 2, text: 'Overview' },
    { line: 12, level: 2, text: 'What’s new?' },
  ]

  it('finds a heading by its slug, ignoring inline formatting', () => {
    expect(headingForSlug(headings, 'set-up')).toStrictEqual({ heading: headings[1], occurrence: 0 })
    expect(headingForSlug(headings, 'whats-new')).toStrictEqual({ heading: headings[3], occurrence: 0 })
  })

  it('numbers duplicate headings like GitHub: overview, overview-1', () => {
    expect(headingForSlug(headings, 'overview')).toStrictEqual({ heading: headings[0], occurrence: 0 })
    expect(headingForSlug(headings, 'overview-1')).toStrictEqual({ heading: headings[2], occurrence: 1 })
  })

  it('returns null when no heading matches', () => {
    expect(headingForSlug(headings, 'missing')).toBeNull()
    expect(headingForSlug([], 'overview')).toBeNull()
  })
})
