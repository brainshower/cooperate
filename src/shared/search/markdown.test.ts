// Markdown normalisation of provider text — Test Plan §3.5 (T-U-066), REQ-033.

import { describe, it, expect } from 'vitest'
import { toSearchMarkdown, resultToMarkdown } from './markdown'

describe('search Markdown normalisation', () => {
  it('T-U-066 decodes entities, converts emphasis, and drops every other tag (REQ-033)', () => {
    // The exact shape a provider returns: match highlights plus escaped
    // punctuation. This is the live text T-M-001 surfaced, not an invention.
    expect(toSearchMarkdown('A short account of <strong>laying</strong> and twisting &#x2014; Cooper&#x27;s method.'))
      .toBe('A short account of **laying** and twisting — Cooper\'s method.')

    // Named, decimal and hex entities.
    expect(toSearchMarkdown('&quot;stale&quot; &amp; fresh')).toBe('"stale" & fresh')
    expect(toSearchMarkdown('caf&#233; &#x2026;')).toBe('café …')
    expect(toSearchMarkdown('a&nbsp;b')).toBe('a b')

    // Emphasis, including tags carrying attributes, and italic as `_` so that
    // italic adjacent to bold cannot run together into an ambiguous `***`.
    expect(toSearchMarkdown('<strong class="hl">a</strong><em>b</em>')).toBe('**a**_b_')
    expect(toSearchMarkdown('<b>a</b> and <i>b</i>')).toBe('**a** and _b_')

    // Everything else goes, content kept.
    expect(toSearchMarkdown('<div class="x">keep <span>this</span></div>')).toBe('keep this')

    // Unrecognised entities are left exactly as written rather than guessed at.
    expect(toSearchMarkdown('&notanentity; &#x110000; 5 &lt 6')).toBe('&notanentity; &#x110000; 5 &lt 6')

    // Plain text is untouched, and the transform is idempotent — running it
    // twice on already-clean Markdown must not eat the emphasis it just made.
    const plain = 'Bowline, sheet bend, and when each fails.'
    expect(toSearchMarkdown(plain)).toBe(plain)
    expect(toSearchMarkdown(toSearchMarkdown('<strong>a</strong>'))).toBe('**a**')
    expect(toSearchMarkdown('')).toBe('')
  })

  it('T-U-066 strips tags BEFORE decoding, so escaped markup survives as text (REQ-033)', () => {
    // A page about HTML escapes its examples. Decoding first would turn
    // `&lt;div&gt;` into a tag and the next step would delete it — silently
    // losing the very text the result is about. This is the ordering guard.
    expect(toSearchMarkdown('Use &lt;div&gt; for layout')).toBe('Use <div> for layout')
    expect(toSearchMarkdown('&lt;script&gt;alert(1)&lt;/script&gt;')).toBe('<script>alert(1)</script>')
    // And a real tag wrapped around escaped text: the tag goes, the text stays.
    expect(toSearchMarkdown('<em>&lt;br&gt;</em>')).toBe('_<br>_')
  })

  it('T-U-066 leaves fenced code blocks untouched (REQ-033)', () => {
    // The T-M-002 corpus found HTML examples inside fences on MDN and on the
    // WAI-ARIA spec, where the markup IS the subject. Normalising inside the
    // fence would delete it.
    const doc = [
      'Intro with <strong>bold</strong> and &#x27;quotes&#x27;.',
      '',
      '```html',
      '<li role="menuitem">Open file&hellip;</li>',
      '```',
      '',
      'Trailing <em>text</em>.',
    ].join('\n')
    expect(toSearchMarkdown(doc)).toBe([
      "Intro with **bold** and 'quotes'.",
      '',
      '```html',
      '<li role="menuitem">Open file&hellip;</li>',
      '```',
      '',
      'Trailing _text_.',
    ].join('\n'))

    // Blank-line paragraph breaks and indentation survive: `content` arrives as
    // real Markdown and collapsing runs would flatten it.
    expect(toSearchMarkdown('# H\n\npara\n\n-   item')).toBe('# H\n\npara\n\n-   item')
  })

  it('T-U-066 applies to snippet and content, never to title or url (REQ-033)', () => {
    const out = resultToMarkdown({
      title: 'A <strong>title</strong>',
      url: 'https://x.test/a?b=1&amp;c=2',
      snippet: '<strong>hit</strong>',
      content: 'body &amp; more',
    })
    expect(out.snippet).toBe('**hit**')
    expect(out.content).toBe('body & more')
    // A title is short and unmarked; a url must never be rewritten, or the
    // link an agent follows is not the link the provider returned.
    expect(out.title).toBe('A <strong>title</strong>')
    expect(out.url).toBe('https://x.test/a?b=1&amp;c=2')

    // A provider with no content field must not gain an empty one.
    expect(resultToMarkdown({ title: 't', url: 'u', snippet: 's' }))
      .toStrictEqual({ title: 't', url: 'u', snippet: 's' })
    expect('content' in resultToMarkdown({ title: 't', url: 'u', snippet: 's' })).toBe(false)
  })
})
