import { strFromU8 } from 'fflate'
import { posix } from 'node:path'
import { transformOfficeXml } from './docxSeparators'

export interface EpubChapter {
  /** Archive path of the spine document, e.g. `OEBPS/Text/0005.html`. */
  path: string
  /** Chapter title from the navigation document (toc.ncx or EPUB 3 nav), if any. */
  navTitle?: string
  html: string
}

const attr = (xml: string, name: string): string | undefined =>
  new RegExp(`\\b${name}=["']([^"']*)["']`).exec(xml)?.[1]

const decodeEntities = (text: string): string =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, '&')

/** Collapse markup and whitespace in a title fragment down to plain text. */
export const plainTitle = (fragment: string): string =>
  decodeEntities(fragment.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()

const resolve = (dir: string, href: string): string =>
  posix.normalize(posix.join(dir, decodeURIComponent(href.split('#')[0].split('?')[0])))

// officeparser flattens every spine document into one node stream, so the
// chapter boundary and the navigation titles are lost before sections are
// built. Read the package ourselves: spine order from the OPF, titles from
// toc.ncx (EPUB 2) or the EPUB 3 nav document, one chapter per spine item.
// Returns null when the archive is not a readable EPUB package, so the caller
// can fall back to officeparser's own handling and error taxonomy.
export function readEpubChapters(bytes: Buffer): EpubChapter[] | null {
  let chapters: EpubChapter[] | null = null
  transformOfficeXml(bytes, files => {
    const text = (name: string) => (files[name] ? strFromU8(files[name]) : '')
    const container = text('META-INF/container.xml')
    const opfPath =
      attr(container.match(/<rootfile\b[^>]*>/)?.[0] ?? '', 'full-path') ??
      Object.keys(files).find(name => /\.opf$/i.test(name))
    if (!opfPath || !files[opfPath]) return false
    const opf = text(opfPath)
    const opfDir = posix.dirname(opfPath) === '.' ? '' : posix.dirname(opfPath)
    const manifest = new Map<string, { href: string; mediaType: string; properties: string }>()
    for (const match of opf.matchAll(/<(?:opf:)?item\b[^>]*>/g)) {
      const id = attr(match[0], 'id')
      const href = attr(match[0], 'href')
      if (id && href)
        manifest.set(id, { href, mediaType: attr(match[0], 'media-type') ?? '', properties: attr(match[0], 'properties') ?? '' })
    }
    const titles = new Map<string, string>()
    const remember = (href: string, title: string, base: string) => {
      const path = resolve(base, href)
      if (title && !titles.has(path)) titles.set(path, title)
    }
    // EPUB 2: <navPoint><navLabel><text>Title</text></navLabel><content src="..."/></navPoint>
    const ncxItem = [...manifest.values()].find(item => /dtbncx/i.test(item.mediaType) || /\.ncx$/i.test(item.href))
    const ncxPath = ncxItem ? resolve(opfDir, ncxItem.href) : Object.keys(files).find(name => /\.ncx$/i.test(name))
    if (ncxPath && files[ncxPath]) {
      const ncxDir = posix.dirname(ncxPath) === '.' ? '' : posix.dirname(ncxPath)
      for (const match of text(ncxPath).matchAll(/<navLabel\b[^>]*>([\s\S]*?)<\/navLabel>\s*<content\b[^>]*>/g)) {
        const src = attr(match[0].slice(match[0].lastIndexOf('<content')), 'src')
        const label = match[1].match(/<text\b[^>]*>([\s\S]*?)<\/text>/)?.[1] ?? ''
        if (src) remember(src, plainTitle(label), ncxDir)
      }
    }
    // EPUB 3: <nav epub:type="toc"> … <a href="...">Title</a>
    const navItem = [...manifest.values()].find(item => item.properties.split(/\s+/).includes('nav'))
    if (navItem) {
      const navPath = resolve(opfDir, navItem.href)
      const navDir = posix.dirname(navPath) === '.' ? '' : posix.dirname(navPath)
      const nav = text(navPath).match(/<nav\b[^>]*epub:type=["']toc["'][^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? text(navPath)
      for (const match of nav.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)) {
        const href = attr(match[0].slice(0, match[0].indexOf('>') + 1), 'href')
        if (href) remember(href, plainTitle(match[1]), navDir)
      }
    }
    const spine: EpubChapter[] = []
    for (const match of opf.matchAll(/<(?:opf:)?itemref\b[^>]*>/g)) {
      const item = manifest.get(attr(match[0], 'idref') ?? '')
      if (!item || !/html/i.test(item.mediaType)) continue
      const path = resolve(opfDir, item.href)
      if (!files[path]) continue
      spine.push({ path, navTitle: titles.get(path), html: text(path) })
    }
    if (spine.length) chapters = spine
    return false
  })
  return chapters
}

/** A readable fallback name for a chapter with no navigation title and no
 *  usable heading: its file stem, e.g. `Text/titlepage.xhtml` → `titlepage`. */
export const chapterStem = (path: string): string =>
  posix.basename(path).replace(/\.[^.]+$/, '')
