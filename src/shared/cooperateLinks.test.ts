// What a link an extension panel asks to open is (Panel Links REQ-003–REQ-006,
// panel-links §4.1).
import { describe, expect, it, test } from 'vitest'
import { cooperateLinkTarget, expandHome } from './cooperateLinks'

describe(cooperateLinkTarget, () => {
  it('T-U-001 a web link needs http(s):// and a host, and is trimmed', () => {
    expect(cooperateLinkTarget('https://acme.com/pricing')).toStrictEqual({ kind: 'web', url: 'https://acme.com/pricing' })
    expect(cooperateLinkTarget('  HTTP://acme.com ')).toStrictEqual({ kind: 'web', url: 'HTTP://acme.com' })
    expect(cooperateLinkTarget('http://127.0.0.1:4100/a?b=1#c')).toStrictEqual({ kind: 'web', url: 'http://127.0.0.1:4100/a?b=1#c' })
    expect(cooperateLinkTarget('https://')).toStrictEqual({ kind: 'none' })
    expect(cooperateLinkTarget('https:// acme.com')).toStrictEqual({ kind: 'none' })
  })

  it('T-U-002 an in-app link names a board card, a map node, an extension record or an artifact', () => {
    expect(cooperateLinkTarget('cooperate:board/brd_ffb707/crd_2f17e9')).toStrictEqual({ kind: 'show', show: { kind: 'board', id: 'brd_ffb707', itemId: 'crd_2f17e9' } })
    expect(cooperateLinkTarget('cooperate:board/brd_ffb707')).toStrictEqual({ kind: 'show', show: { kind: 'board', id: 'brd_ffb707' } })
    expect(cooperateLinkTarget('cooperate:map/map_1/node_2')).toStrictEqual({ kind: 'show', show: { kind: 'map', id: 'map_1', itemId: 'node_2' } })
    expect(cooperateLinkTarget('cooperate:map/map_1')).toStrictEqual({ kind: 'show', show: { kind: 'map', id: 'map_1' } })
    expect(cooperateLinkTarget('cooperate:item/itm_9/note_3fa2c1')).toStrictEqual({ kind: 'show', show: { kind: 'extension', id: 'itm_9', itemId: 'note_3fa2c1' } })
    expect(cooperateLinkTarget('cooperate:item/itm_9/')).toStrictEqual({ kind: 'show', show: { kind: 'extension', id: 'itm_9' } })
    expect(cooperateLinkTarget('cooperate:artifact/art_1')).toStrictEqual({ kind: 'show', show: { kind: 'artifact', id: 'art_1' } })
  })

  it('T-U-002 the scheme and kind are case-insensitive, a leading slash is allowed and ids are decoded', () => {
    expect(cooperateLinkTarget('Cooperate:ARTIFACT/art_1')).toStrictEqual({ kind: 'show', show: { kind: 'artifact', id: 'art_1' } })
    expect(cooperateLinkTarget('cooperate://board/brd_1')).toStrictEqual({ kind: 'show', show: { kind: 'board', id: 'brd_1' } })
    expect(cooperateLinkTarget('cooperate:board/brd%5F1/crd%2D2')).toStrictEqual({ kind: 'show', show: { kind: 'board', id: 'brd_1', itemId: 'crd-2' } })
  })

  it('T-U-003 a malformed in-app link is not a link', () => {
    for (const href of [
      'cooperate:artifact/art_1/x', // an artifact has no second part
      'cooperate:terminal/t1', // not a kind a link can show
      'cooperate:board', // no id
      'cooperate:board/', // empty id
      'cooperate:board/a/b/c', // an extra part
      'cooperate:board/a b', // a space in an id
      'cooperate:board/a/b c',
      'cooperate:board/%E0%A4%A', // undecodable: kept as written, which has a %
      'cooperate:',
    ]) expect(cooperateLinkTarget(href), href).toStrictEqual({ kind: 'none' })
  })

  it('T-U-004 a path stays a path, fragment and all, for the Markdown resolver', () => {
    expect(cooperateLinkTarget('/docs/spec.md#L40')).toStrictEqual({ kind: 'path', href: '/docs/spec.md#L40' })
    expect(cooperateLinkTarget('docs/spec.md')).toStrictEqual({ kind: 'path', href: 'docs/spec.md' })
    expect(cooperateLinkTarget('docs/My Notes.md#setup')).toStrictEqual({ kind: 'path', href: 'docs/My Notes.md#setup' })
    expect(cooperateLinkTarget('~/Desktop/brief.pdf')).toStrictEqual({ kind: 'path', href: '~/Desktop/brief.pdf' })
    expect(cooperateLinkTarget('C:\\notes\\a.txt')).toStrictEqual({ kind: 'path', href: 'C:\\notes\\a.txt' })
  })

  it('T-U-005 anything else is not a link, and nothing throws', () => {
    for (const href of ['', '   ', null, undefined, 42, {}, [], '#top', '//host/x', 'javascript:alert(1)', 'JavaScript:alert(1)',
      'file:///etc/passwd', 'mailto:a@b.c', 'data:text/html,<b>x</b>', 'ftp://acme.com']) {
      expect(cooperateLinkTarget(href), String(href)).toStrictEqual({ kind: 'none' })
    }
  })
})

describe(expandHome, () => {
  it('T-U-006 puts the home folder in for ~ and ~/, and leaves other paths alone', () => {
    expect(expandHome('~/Desktop/a.pdf', '/fixture/local-account')).toBe('/fixture/local-account/Desktop/a.pdf')
    expect(expandHome('~/Desktop/a.pdf', '/home/dev/')).toBe('/home/dev/Desktop/a.pdf')
    expect(expandHome('~', '/fixture/local-account/')).toBe('/fixture/local-account/')
    expect(expandHome('~other/a', '/fixture/local-account')).toBe('~other/a')
    expect(expandHome('/abs', '/fixture/local-account')).toBe('/abs')
    expect(expandHome('docs/~/a', '/fixture/local-account')).toBe('docs/~/a')
  })
})

test('T-U-25.1.09 chat and message links', () => {
  expect(cooperateLinkTarget('cooperate:chat/c')).toStrictEqual({ kind: 'show', show: { kind: 'chat', id: 'c' } })
  expect(cooperateLinkTarget('cooperate:chat/c/a')).toStrictEqual({ kind: 'show', show: { kind: 'chat', id: 'c', itemId: 'a' } })
})
test.each(['', '/entry', 'bad!', 'c/', 'c/a/b', 'c/a%2Fb'])('T-U-25.1.10 rejects chat/%s', rest => {
  expect(cooperateLinkTarget('cooperate:chat/' + rest)).toStrictEqual({ kind: 'none' })
})
