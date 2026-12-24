import { englishT } from '../../shared/i18n'
// =============================================================================
// Export HTML (Requirements REQ-022.5, REQ-023): one file that renders an
// artifact offline in a browser. It is the built frame (dist/artifact-frame)
// with everything inlined: the frame's page and styles, the Tailwind runtime,
// the frame's script and the library chunks the artifact uses, the artifact's
// source and the current theme's variables. Nothing of CoOperate's is in it:
// no preload, no viewer channel and no workspace path. A small script stands
// in for the viewer: it hands the frame the theme and the source.
// =============================================================================

import fs from 'fs/promises'
import path from 'path'
import type { ArtifactFrameTheme, ArtifactKind } from '../../shared/artifacts'

/** `modules.json`, written by scripts/buildArtifactFrame.mjs. */
export interface FrameModuleGraph {
  entry: string
  files: Record<string, { source?: string; imports: Array<{ file: string; lazy?: boolean }> }>
}

/** One built frame script, by its path in the frame folder. */
export interface FrameModule { file: string; code: string }

export interface ArtifactExportInput {
  label: string
  kind: ArtifactKind
  source: string
  theme: ArtifactFrameTheme
  frame: { indexHtml: string; tailwindJs: string; graph: FrameModuleGraph; modules: FrameModule[] }
}

/** The name the frame's scripts import each other by inside the export. */
const SPECIFIER_PREFIX = 'artifact-frame/'
const TAILWIND_TAG = '<script src="./tailwind.js"></script>'
const FRAME_TAG = '<script type="module" src="./frame.js"></script>'

/** A page that can load nothing from anywhere: what it needs is inside it. */
export const ARTIFACT_EXPORT_CSP = [
  "default-src 'none'", "script-src 'unsafe-inline' 'unsafe-eval' blob:", "style-src 'unsafe-inline'",
  "img-src data: blob:", "font-src data:", "media-src data: blob:", "connect-src 'none'", "form-action 'none'", "base-uri 'none'",
].join('; ')

/** What an artifact imports from the frame's lazy libraries, by the built
 *  chunk's source: a package name, or a `@/components/…` path. Undefined for
 *  the frame's own small helpers, which always go in. */
function libraryOf(source: string | undefined): string | undefined {
  if (!source) return undefined
  const ui = /(?:^|\/)artifact-frame\/shadcn\/ui\/([a-z-]+)\.tsx$/.exec(source)
  if (ui) return `@/components/ui/${ui[1]}`
  const component = /(?:^|\/)artifact-frame\/components\/([a-z-]+)\.tsx$/.exec(source)
  if (component) return `@/components/${component[1]}`
  const packaged = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(source)
  return packaged ? packaged[1] : undefined
}

/** React is what every React artifact compiles to, named or not. */
const ALWAYS = new Set(['react', 'react-dom'])

function mentions(source: string, library: string): boolean {
  const name = library.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`['"\`]${name}(?:['"\`/.])`).test(source)
}

/** The built frame files an export of `source` needs: everything the frame
 *  loads at once, the lazy libraries the artifact names, and everything those
 *  may load later (a Mermaid diagram type, say). A library the artifact never
 *  names stays out, so a small artifact is a small file. */
export function frameFilesFor(graph: FrameModuleGraph, kind: ArtifactKind, source: string): string[] {
  const wanted = new Set<string>()
  const queue = [graph.entry]
  while (queue.length) {
    const file = queue.pop()!
    if (wanted.has(file)) continue
    const node = graph.files[file]
    if (!node) throw new Error(englishT('panels:artifactExport.frameIncomplete', { details: String(file) }))
    wanted.add(file)
    for (const next of node.imports) {
      if (next.lazy && file === graph.entry) {
        const library = libraryOf(graph.files[next.file]?.source)
        // An HTML artifact cannot import: it gets none of the libraries.
        if (library && !ALWAYS.has(library) && (kind === 'html' || !mentions(source, library))) continue
      }
      queue.push(next.file)
    }
  }
  return [...wanted].sort((a, b) => (a === graph.entry ? -1 : b === graph.entry ? 1 : a.localeCompare(b)))
}

/** Point a built file's imports at the names the export's import map knows.
 *  esbuild writes each as a double-quoted relative path. */
function rewriteImports(module: FrameModule, graph: FrameModuleGraph): string {
  let code = module.code
  for (const { file } of graph.files[module.file]?.imports ?? []) {
    let relative = path.posix.relative(path.posix.dirname(module.file), file)
    if (!relative.startsWith('.')) relative = `./${relative}`
    code = code.split(`"${relative}"`).join(`"${SPECIFIER_PREFIX}${file}"`)
  }
  return code
}

/** JSON that is safe inside a <script> element: no `<`, so nothing in it can
 *  end the element or start a comment. */
function inert(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}
const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// Runs in the exported page. It stands in for the viewer: the frame asks its
// host for messages, and gets the theme and the source at once. A link the
// user clicks opens in a new tab (the frame itself never navigates).
const BOOTSTRAP = `(() => {
  const read = id => JSON.parse(document.getElementById(id).textContent)
  const artifact = read('artifact-export')
  const openLink = window.open.bind(window)
  window.artifactHost = {
    send(message) { if (message && message.type === 'link' && /^https?:\\/\\//i.test(message.url)) openLink(message.url, '_blank', 'noopener') },
    onMessage(handler) {
      handler({ type: 'theme', theme: artifact.theme })
      handler({ type: 'source', kind: artifact.kind, text: artifact.source })
    },
  }
  const classic = document.createElement('script')
  classic.textContent = read('artifact-export-tailwind')
  document.head.appendChild(classic)
  const imports = {}
  for (const block of document.querySelectorAll('script[data-frame-module]')) {
    imports[${JSON.stringify(SPECIFIER_PREFIX)} + block.dataset.frameModule] = URL.createObjectURL(new Blob([JSON.parse(block.textContent)], { type: 'text/javascript' }))
  }
  const map = document.createElement('script')
  map.type = 'importmap'
  map.textContent = JSON.stringify({ imports })
  document.head.appendChild(map)
  const start = document.createElement('script')
  start.type = 'module'
  start.textContent = 'import ' + JSON.stringify(${JSON.stringify(SPECIFIER_PREFIX)} + artifact.entry)
  document.head.appendChild(start)
})()`

/** The exported page. Pure: the same input gives the same file. */
export function buildArtifactExportHtml(input: ArtifactExportInput): string {
  const { frame } = input
  if (!frame.indexHtml.includes(TAILWIND_TAG) || !frame.indexHtml.includes(FRAME_TAG) || !frame.indexHtml.includes('</body>'))
    throw new Error(englishT('panels:artifactExport.frameVersion'))
  const modules = frame.modules.map(module =>
    `<script type="application/json" data-frame-module="${escapeHtml(module.file)}">${inert(rewriteImports(module, frame.graph))}</script>`)
  const payload = { kind: input.kind, source: input.source, theme: input.theme, entry: frame.graph.entry }
  const body = [
    `<script type="application/json" id="artifact-export">${inert(payload)}</script>`,
    `<script type="application/json" id="artifact-export-tailwind">${inert(frame.tailwindJs)}</script>`,
    ...modules,
    `<script>${BOOTSTRAP}</script>`,
  ].join('\n')
  // Function replacements: `$` in the label or the scripts is not a pattern.
  return frame.indexHtml
    .replace(TAILWIND_TAG, () => '')
    .replace(FRAME_TAG, () => '')
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(input.label)}</title>\n<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_EXPORT_CSP}">`)
    .replace('</body>', () => `${body}\n</body>`)
}

/** Read the built frame from `frameDir` and build the export for one artifact. */
export async function exportArtifactHtml(frameDir: string, artifact: Omit<ArtifactExportInput, 'frame'>): Promise<string> {
  const read = (file: string) => fs.readFile(path.join(frameDir, file), 'utf8')
  const [indexHtml, tailwindJs, graph] = await Promise.all([read('index.html'), read('tailwind.js'), read('modules.json').then(text => JSON.parse(text) as FrameModuleGraph)])
  const modules = await Promise.all(frameFilesFor(graph, artifact.kind, artifact.source).map(async file => ({ file, code: await read(file) })))
  return buildArtifactExportHtml({ ...artifact, frame: { indexHtml, tailwindJs, graph, modules } })
}
