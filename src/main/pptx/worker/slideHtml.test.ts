// PPTX Presentations — pptx-html's document made safe to print as one PDF (REQ-009).
// Test Plan §4.2.6 (T-U-082).
import { describe, expect, it } from 'vitest'
import { scopeSlideIds } from './slideHtml'

const slide = (n: number, body: string) => `<section class="pxh-slide" data-pxh-slide="${n}">${body}</section>`

describe('scopeSlideIds (REQ-009)', () => {
  it('T-U-082 the same id on two slides becomes two ids, each slide pointing at its own', () => {
    const body = '<svg><defs><clipPath id="pxh-p0"><path d="M0 0"/></clipPath></defs><g clip-path="url(#pxh-p0)"><image href="data:x"/></g></svg>'
    const html = `<main>${slide(1, body)}${slide(21, body)}</main>`
    const out = scopeSlideIds(html)
    expect(out).toContain('<clipPath id="pxh-s1-pxh-p0">')
    expect(out).toContain('clip-path="url(#pxh-s1-pxh-p0)"')
    expect(out).toContain('<clipPath id="pxh-s21-pxh-p0">')
    expect(out).toContain('clip-path="url(#pxh-s21-pxh-p0)"')
    expect(out).not.toMatch(/"pxh-p0"|#pxh-p0\)/)
  })

  it('T-U-082 rewrites quoted and entity-quoted url() and href / xlink:href references', () => {
    const body = '<linearGradient id="g"/><rect fill="url(\'#g\')"/><rect style="fill:url(&quot;#g&quot;)"/><use href="#g"/><use xlink:href="#g"/>'
    const out = scopeSlideIds(slide(3, body))
    expect(out).toContain('fill="url(\'#pxh-s3-g\')"')
    expect(out).toContain('fill:url(&quot;#pxh-s3-g&quot;)')
    expect(out).toContain('<use href="#pxh-s3-g"/>')
    expect(out).toContain('<use xlink:href="#pxh-s3-g"/>')
  })

  it('T-U-082 leaves references to ids the slide does not define, data-*-id attributes, and text outside slides alone', () => {
    const body = '<g data-pxh-id="a" clip-path="url(#elsewhere)"><a href="#top">x</a></g><clipPath id="c"/>'
    const html = `<div id="top"></div>${slide(2, body)}`
    const out = scopeSlideIds(html)
    expect(out).toContain('<div id="top"></div>')
    expect(out).toContain('data-pxh-id="a"')
    expect(out).toContain('url(#elsewhere)')
    expect(out).toContain('href="#top"')
    expect(out).toContain('<clipPath id="pxh-s2-c"/>')
  })

  it('T-U-082 a slide with no ids, and a document with no slides, come back unchanged', () => {
    const plain = slide(1, '<svg><rect/></svg>')
    expect(scopeSlideIds(plain)).toBe(plain)
    expect(scopeSlideIds('<p>no deck</p>')).toBe('<p>no deck</p>')
  })
})
