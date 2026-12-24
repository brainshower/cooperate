// PPTX Presentations REQ-008 AC2: pptx-html's document made script-free.
// pptx-html keeps pictures as base64 in a JSON block and fills them in with an
// inline script; the render window runs with JavaScript off, so the pictures
// become data: URIs here and every <script> is removed.

const ASSETS_BLOCK = /<script type="application\/json" id="pxh-assets">([\s\S]*?)<\/script>/
const IR_BLOCK = /<script type="application\/json" id="pxh-ir">([\s\S]*?)<\/script>/

function parseJson(text: string | undefined): unknown {
  if (!text) return {}
  try { return JSON.parse(text) } catch { return {} }
}

export function inlineAssets(html: string): string {
  const assets = parseJson(ASSETS_BLOCK.exec(html)?.[1]) as Record<string, string>
  const ir = parseJson(IR_BLOCK.exec(html)?.[1]) as { assets?: Array<{ name: string; contentType: string }> }
  const types = new Map((ir.assets ?? []).map(entry => [entry.name, entry.contentType]))
  const withAssets = html.replace(/<(image|img)\b([^>]*?)\bdata-pxh-asset="([^"]+)"([^>]*)>/g, (whole, tag: string, before: string, name: string, after: string) => {
    const data = assets[name]
    if (typeof data !== 'string' || !/^[A-Za-z0-9+/=]*$/.test(data)) return whole
    const url = `data:${types.get(name) ?? 'application/octet-stream'};base64,${data}`
    return `<${tag}${before}data-pxh-asset="${name}" ${tag === 'image' ? 'href' : 'src'}="${url}"${after}>`
  })
  return withAssets.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
}

const SLIDE_SECTION = /(<section\b[^>]*\bdata-pxh-slide="(\d+)"[^>]*>)([\s\S]*?)(<\/section>)/g

/**
 * Gives each slide's ids a slide prefix. pptx-html numbers a slide's clip paths
 * (and other defs) from `pxh-p0` again on every slide, so in one document
 * `url(#pxh-p0)` on slide 21 resolves to slide 1's def, even while slide 1 is
 * hidden. A PDF of the whole deck drew later slides' pictures through earlier
 * slides' clips, as small cropped fragments; slide images lost gradient fills
 * (a radial glow) and drew round photos as squares.
 */
export function scopeSlideIds(html: string): string {
  return html.replace(SLIDE_SECTION, (_whole, open: string, slide: string, body: string, close: string) => {
    const ids = new Set(Array.from(body.matchAll(/(?<=\s)id="([^"]+)"/g), match => match[1]!))
    if (ids.size === 0) return open + body + close
    const scoped = (id: string): string => `pxh-s${slide}-${id}`
    const scopedBody = body
      .replace(/(?<=\s)id="([^"]+)"/g, (whole, id: string) => `id="${scoped(id)}"`)
      // References: url(#id) with or without quotes (entity-encoded inside attributes), and href="#id".
      .replace(/url\((\s*(?:&quot;|["'])?)#([^)"'&\s]+)((?:&quot;|["'])?\s*)\)/g, (whole, before: string, id: string, after: string) =>
        ids.has(id) ? `url(${before}#${scoped(id)}${after})` : whole)
      .replace(/(?<=\s)((?:xlink:)?href)="#([^"]+)"/g, (whole, attr: string, id: string) => ids.has(id) ? `${attr}="#${scoped(id)}"` : whole)
    return open + scopedBody + close
  })
}

/**
 * Marks every declaration !important. Inserted sheets lose to the document's own
 * stylesheet at equal specificity, so without it pptx-html's deck padding and
 * slide widths would win and shift every slide.
 */
export function important(css: string): string {
  return css.replace(/\{([^}]*)\}/g, (_, body: string) => `{${body.split(';').filter(d => d.trim()).map(d => `${d.trim()} !important`).join(';')}}`)
}

/** CSS that lays one slide per viewport (render) or per page (PDF). */
export function deckLayoutCss(widthPx: number, heightPx: number): string {
  return important([
    'html,body{margin:0;padding:0;background:#fff}',
    '.pxh-deck{display:block;padding:0;margin:0;gap:0}',
    '.pxh-aside{display:none}',
    `.pxh-slide{width:${widthPx}px;height:${heightPx}px;box-shadow:none;margin:0;overflow:hidden;break-after:page;page-break-after:always}`,
    `.pxh-slide > svg{display:block;width:${widthPx}px;height:${heightPx}px}`,
  ].join('\n'))
}
