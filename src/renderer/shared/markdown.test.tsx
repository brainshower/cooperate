// Test Plan: map-panel §4.1.5
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import Markdown from './MarkdownContent'
const render = (text: string) => renderToStaticMarkup(<Markdown text={text} />)
test('T-U-5B.1.22 bare URLs autolink', () => { expect(render('https://example.com')).toContain('href="https://example.com"') })
test('T-U-5B.1.23 single newline stays one paragraph with a break', () => { expect(render('one\ntwo')).toBe('<p>one<br/>\ntwo</p>') })
test('T-U-5B.1.24 blank line starts a paragraph', () => { expect(render('one\n\ntwo')).toBe('<p>one</p>\n<p>two</p>') })
test('T-U-5B.1.25 lists, fences and headings survive breaks', () => { const html = render('# Heading\n\n- one\n- two\n\n```js\nconst x = 1\n```'); expect(html).toContain('<h1>Heading</h1>'); expect(html).toContain('<ul>'); expect(html).toContain('<pre><code class="language-js">') })
test('T-U-5B.1.26 body and comment renderers delegate to the single markdown configuration', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  for (const path of ['./EditableBody.tsx', './CardComments.tsx']) { expect(read(path)).toContain('MarkdownContent'); expect(read(path)).not.toMatch(/remarkPlugins|remark-gfm|remark-breaks/) }
  expect(read('./MarkdownContent.tsx')).toContain('{...markdownConfig}')
})
