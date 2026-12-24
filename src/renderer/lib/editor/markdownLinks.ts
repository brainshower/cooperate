// What a click on a link in the Markdown preview should do. The app window
// can't navigate or open windows, so the preview handles every click itself:
// web links go to the system browser, `#heading` scrolls within the file, and
// paths open the file in the app (resolved from the Markdown file's folder).

import { formatLocator, parseLocator } from '../../../shared/runtimeLocator'
import { createHeadingIdTracker, type DocumentHeading } from './parseDocumentHeadings'
import { normaliseHeadingText } from './previewHeadingNavigation'

/** Where to land inside a file once it is open. */
export type PanelJump = { heading: string } | { line: number }

export type MarkdownLinkAction =
  | { kind: 'external'; url: string }
  | { kind: 'heading'; slug: string }
  | { kind: 'file'; candidates: string[]; jump?: PanelJump }
  | { kind: 'none' }

const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const WINDOWS_DRIVE = /^[a-z]:[\\/]/i
const LINE_FRAGMENT = /^L(\d+)(?:-L?\d+)?$/i

function decode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** Resolve `.` and `..` in a forward-slash path. Keeps a leading `/` or drive. */
function normalisePath(path: string): string {
  const absolute = path.startsWith('/')
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length && parts[parts.length - 1] !== '..' && !/^[a-z]:$/i.test(parts[parts.length - 1])) parts.pop()
      else if (!absolute && !parts.length) parts.push('..')
      continue
    }
    parts.push(part)
  }
  return (absolute ? '/' : '') + parts.join('/')
}

function dirname(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash <= 0 ? (path.startsWith('/') ? '/' : '') : path.slice(0, slash)
}

/** A file locator split into runtime and forward-slash path, with a way back. */
function splitLocator(locator: string): { path: string; rebuild: (path: string) => string } {
  const { runtimeId, path } = parseLocator(locator)
  const windows = path.includes('\\') && !path.includes('/')
  const posix = windows ? path.replace(/\\/g, '/') : path
  return {
    path: posix,
    rebuild: (resolved) => formatLocator({ runtimeId, path: windows ? resolved.replace(/\//g, '\\') : resolved }),
  }
}

function jumpFor(fragment: string): PanelJump | undefined {
  if (!fragment) return undefined
  const line = LINE_FRAGMENT.exec(fragment)
  if (line) return { line: Number(line[1]) }
  return { heading: decode(fragment).toLowerCase() }
}

/**
 * Decide what a clicked href does. `sourcePath` is the Markdown file's own
 * path (a local path or runtime locator); `rootPath` is the workspace root,
 * used for links that start with `/` (GitHub's repository-root style). Such a
 * link also tries the path as written, so absolute file paths work too; the
 * caller opens the first candidate that exists.
 */
export function markdownLinkAction(href: string | null | undefined, sourcePath: string, rootPath?: string): MarkdownLinkAction {
  const link = href?.trim() ?? ''
  if (!link) return { kind: 'none' }

  if (link.startsWith('#')) {
    const slug = decode(link.slice(1)).toLowerCase()
    return slug ? { kind: 'heading', slug } : { kind: 'none' }
  }
  if (/^https?:\/\//i.test(link)) return { kind: 'external', url: link }
  if (link.startsWith('//') || (SCHEME.test(link) && !WINDOWS_DRIVE.test(link))) return { kind: 'none' }

  const hash = link.indexOf('#')
  const fragment = hash < 0 ? '' : link.slice(hash + 1)
  const target = decode((hash < 0 ? link : link.slice(0, hash)).split('?')[0]).replace(/\\/g, '/')
  if (!target) return { kind: 'none' }

  const source = splitLocator(sourcePath)
  const candidates: string[] = []
  if (WINDOWS_DRIVE.test(target)) {
    candidates.push(source.rebuild(normalisePath(target)))
  } else if (target.startsWith('/')) {
    if (rootPath) {
      const root = splitLocator(rootPath)
      candidates.push(root.rebuild(normalisePath(`${root.path}/${target}`)))
    }
    candidates.push(source.rebuild(normalisePath(target)))
  } else {
    candidates.push(source.rebuild(normalisePath(`${dirname(source.path)}/${target}`)))
  }

  const jump = jumpFor(fragment)
  return { kind: 'file', candidates: [...new Set(candidates)], ...(jump ? { jump } : {}) }
}

/** The heading a GitHub-style slug points at, with which same-text heading it
 *  is (0 for the first). Duplicate headings get `-1`, `-2`… as on GitHub. */
export function headingForSlug(
  headings: DocumentHeading[],
  slug: string,
): { heading: DocumentHeading; occurrence: number } | null {
  const idFor = createHeadingIdTracker()
  const seen = new Map<string, number>()
  for (const heading of headings) {
    // Counted the way the preview matches headings, by normalised text.
    const key = normaliseHeadingText(heading.text)
    const occurrence = seen.get(key) ?? 0
    seen.set(key, occurrence + 1)
    if (idFor(heading.text) === slug) return { heading, occurrence }
  }
  return null
}
