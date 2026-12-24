export const attr = (xml: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(xml)?.[1]
const named: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }
// XML's five named characters and its numeric references (&#39;, &#x65E5;), in one pass, so an
// escaped ampersand before one (&amp;#39;) stays the text it is.
export const decodeXml = (s: string) => s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-fA-F]+);/g, (whole, name: string) => {
  if (name[0] !== '#') return named[name]
  const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
  return code <= 0x10FFFF ? String.fromCodePoint(code) : whole
})
export const encodeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
// Text as a cell holds it (ECMA-376 ST_Xstring): Excel reads _x000D_ in it as the character with
// that code. A carriage return is written so, since XML turns a bare one into a line feed, and text
// that only looks like such a code has its underscore written as one, so it stays the text it is.
export const cellText = (s: string) => s.replace(/_(?=x[0-9a-fA-F]{4}_)/g, '_x005F_').replace(/\r/g, '_x000D_')
export const textOfCell = (s: string) => s.replace(/_x([0-9a-fA-F]{4})_/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
