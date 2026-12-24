// Export HTML (Artifacts REQ-022.5, REQ-023): the exported page as a pure
// function of the built frame, the artifact and the theme. The offline render
// in a real browser is T-E-027; here the page's own script is run against a
// stand-in document to check what it hands the frame.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fsSync from 'fs'
import os from 'os'
import path from 'path'
import vm from 'vm'
import { buildArtifactFrame } from '../../../scripts/buildArtifactFrame.mjs'
import { ARTIFACT_EXPORT_CSP, buildArtifactExportHtml, exportArtifactHtml, frameFilesFor, type ArtifactExportInput, type FrameModuleGraph } from './artifactExport'
import { ARTIFACT_FRAME_CHANNEL, ARTIFACT_FRAME_SCHEME } from '../../shared/artifacts'

const INDEX = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Artifact</title>
<style>html { background: var(--background, transparent); }</style>
<script src="./tailwind.js"></script>
<style type="text/tailwindcss">@theme inline { --color-background: var(--background); }</style>
<script type="module" src="./frame.js"></script>
</head>
<body>
<div id="artifact-root"></div>
</body>
</html>`

const graph: FrameModuleGraph = { entry: 'frame.js', files: {
  'frame.js': { imports: [
    { file: 'chunks/chunk-SHARED.js' },
    { file: 'chunks/react-AAAA.js', lazy: true }, { file: 'chunks/es6-RECH.js', lazy: true }, { file: 'chunks/mermaid.core-MERM.js', lazy: true },
    { file: 'chunks/card-CARD.js', lazy: true }, { file: 'chunks/chart-CHRT.js', lazy: true }, { file: 'chunks/mermaid-COMP.js', lazy: true },
    { file: 'chunks/cn-CNCN.js', lazy: true },
  ] },
  'chunks/chunk-SHARED.js': { imports: [] },
  'chunks/react-AAAA.js': { source: 'node_modules/react/index.js', imports: [{ file: 'chunks/chunk-SHARED.js' }] },
  'chunks/es6-RECH.js': { source: 'node_modules/recharts/es6/index.js', imports: [{ file: 'chunks/chunk-SHARED.js' }] },
  'chunks/mermaid.core-MERM.js': { source: 'node_modules/mermaid/dist/mermaid.core.mjs', imports: [{ file: 'chunks/flowDiagram-FLOW.js', lazy: true }] },
  'chunks/flowDiagram-FLOW.js': { imports: [] },
  'chunks/card-CARD.js': { source: 'src/artifact-frame/shadcn/ui/card.tsx', imports: [{ file: 'chunks/cn-CNCN.js' }] },
  'chunks/chart-CHRT.js': { source: 'src/artifact-frame/shadcn/ui/chart.tsx', imports: [{ file: 'chunks/es6-RECH.js' }] },
  'chunks/mermaid-COMP.js': { source: 'src/artifact-frame/components/mermaid.tsx', imports: [{ file: 'chunks/mermaid.core-MERM.js', lazy: true }] },
  'chunks/cn-CNCN.js': { source: 'src/artifact-frame/cn.ts', imports: [] },
} }

const CODE: Record<string, string> = {
  'frame.js': 'import{a}from"./chunks/chunk-SHARED.js";const load={react:()=>import("./chunks/react-AAAA.js"),recharts:()=>import("./chunks/es6-RECH.js")};const html="</script><!--";',
  'chunks/chunk-SHARED.js': 'export const a=1',
  'chunks/react-AAAA.js': 'import"./chunk-SHARED.js";export default 1',
  'chunks/es6-RECH.js': 'import{a}from"./chunk-SHARED.js";export const chart=a',
  'chunks/mermaid.core-MERM.js': 'export const flow=()=>import("./flowDiagram-FLOW.js")',
  'chunks/flowDiagram-FLOW.js': 'export default 2',
  'chunks/card-CARD.js': 'import"./cn-CNCN.js"',
  'chunks/chart-CHRT.js': 'import"./es6-RECH.js"',
  'chunks/mermaid-COMP.js': 'export const m=()=>import("./mermaid.core-MERM.js")',
  'chunks/cn-CNCN.js': 'export const cn=1',
}

const theme = { type: 'dark' as const, vars: { '--background': '#101418', '--foreground': '#e6edf3', '--chart-1': '#0d9488' } }
const SOURCE = `import { Card } from '@/components/ui/card'
export const data = { tasks: [{ title: 'Ship </script> & "quotes"', done: false }] }
export default function Vendors() { return <Card>Northwind $& $1</Card> }`

function input(overrides: Partial<Omit<ArtifactExportInput, 'frame'>> = {}): ArtifactExportInput {
  const artifact = { label: 'Vendor comparison', kind: 'jsx' as const, source: SOURCE, theme, ...overrides }
  const modules = frameFilesFor(graph, artifact.kind, artifact.source).map(file => ({ file, code: CODE[file] }))
  return { ...artifact, frame: { indexHtml: INDEX, tailwindJs: 'window.tailwindRan = "</script>"', graph, modules } }
}

/** Every <script> in the page: its attributes and its text. */
function scripts(html: string): Array<{ attributes: string; text: string }> {
  return [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].map(match => ({ attributes: match[1], text: match[2] }))
}

/** Run the page's own script against a stand-in document, as a browser would. */
function boot(html: string) {
  const blocks = scripts(html)
  const element = (block: { attributes: string; text: string }) => ({
    textContent: block.text,
    dataset: { frameModule: /data-frame-module="([^"]*)"/.exec(block.attributes)?.[1] },
  })
  const appended: Array<{ type?: string; textContent?: string }> = []
  const blobs = new Map<string, string>()
  const opened: unknown[][] = []
  const window: Record<string, unknown> = { open: (...args: unknown[]) => { opened.push(args) } }
  const context = vm.createContext({
    window,
    document: {
      getElementById: (id: string) => { const block = blocks.find(candidate => candidate.attributes.includes(`id="${id}"`)); return block ? element(block) : null },
      querySelectorAll: (selector: string) => selector === 'script[data-frame-module]' ? blocks.filter(block => block.attributes.includes('data-frame-module')).map(element) : [],
      createElement: () => ({}),
      head: { appendChild: (node: { type?: string; textContent?: string }) => { appended.push(node) } },
    },
    URL: { createObjectURL: (blob: { parts: string[] }) => { const url = `blob:null/${blobs.size}`; blobs.set(url, blob.parts.join('')); return url } },
    Blob: class { constructor(readonly parts: string[], readonly options: { type: string }) {} },
    JSON,
  })
  const inline = blocks.filter(block => block.attributes.trim() === '')
  expect(inline).toHaveLength(1)
  vm.runInContext(inline[0].text, context)
  const host = window.artifactHost as { send(message: unknown): void; onMessage(handler: (message: unknown) => void): void }
  const messages: unknown[] = []
  host.onMessage(message => messages.push(message))
  const importMap = JSON.parse(appended.find(node => node.type === 'importmap')!.textContent!) as { imports: Record<string, string> }
  return { appended, blobs, importMap, messages, host, opened, classic: appended.find(node => node.type === undefined)!, start: appended.find(node => node.type === 'module')! }
}

describe('which built frame files an export carries', () => {
  it('carries what the frame loads at once, React, the frame\'s own helpers and only the libraries the artifact names', () => {
    expect(frameFilesFor(graph, 'jsx', SOURCE)).toEqual(['frame.js', 'chunks/card-CARD.js', 'chunks/chunk-SHARED.js', 'chunks/cn-CNCN.js', 'chunks/react-AAAA.js'])
  })

  it('carries a library with everything it may load later, and what a named component is built on', () => {
    const files = frameFilesFor(graph, 'jsx', 'import Mermaid from "@/components/mermaid"\nimport { ChartContainer } from \'@/components/ui/chart.jsx\'')
    expect(files).toEqual(expect.arrayContaining(['chunks/mermaid-COMP.js', 'chunks/mermaid.core-MERM.js', 'chunks/flowDiagram-FLOW.js', 'chunks/chart-CHRT.js', 'chunks/es6-RECH.js']))
    expect(files).not.toContain('chunks/card-CARD.js')
    expect(frameFilesFor(graph, 'jsx', 'const m = require("mermaid")')).toContain('chunks/flowDiagram-FLOW.js')
    expect(frameFilesFor(graph, 'jsx', 'import { LineChart } from "recharts"')).toContain('chunks/es6-RECH.js')
  })

  it('does not take a word in the text for an import, and gives an HTML artifact no libraries', () => {
    expect(frameFilesFor(graph, 'jsx', 'export default () => <p>We chose recharts over mermaid</p>')).toEqual(['frame.js', 'chunks/chunk-SHARED.js', 'chunks/cn-CNCN.js', 'chunks/react-AAAA.js'])
    expect(frameFilesFor(graph, 'html', '<script>import "recharts"</script>')).toEqual(['frame.js', 'chunks/chunk-SHARED.js', 'chunks/cn-CNCN.js', 'chunks/react-AAAA.js'])
  })

  it('fails clearly when the built frame is incomplete', () => {
    const broken: FrameModuleGraph = { entry: 'frame.js', files: { 'frame.js': { imports: [{ file: 'chunks/gone.js' }] } } }
    expect(() => frameFilesFor(broken, 'jsx', '')).toThrow(/incomplete.*chunks\/gone\.js/)
  })
})

describe('the exported page', () => {
  it('is one self-contained file: the source, the theme variables, the frame page and every script inline', () => {
    const html = buildArtifactExportHtml(input())
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('<title>Vendor comparison</title>')
    expect(html).toContain('<style type="text/tailwindcss">')
    expect(html).toContain('<div id="artifact-root"></div>')
    // Nothing is loaded from anywhere: no src or href, and a policy that allows no connection.
    expect(html).not.toMatch(/<script[^>]*\ssrc=/)
    expect(html).not.toMatch(/<link\b/)
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_EXPORT_CSP}">`)
    expect(ARTIFACT_EXPORT_CSP).toContain("connect-src 'none'")
    expect(ARTIFACT_EXPORT_CSP).toContain("default-src 'none'")
    expect(html).not.toMatch(/https?:\/\//)
    const page = boot(html)
    expect(page.messages).toEqual([{ type: 'theme', theme }, { type: 'source', kind: 'jsx', text: SOURCE }])
    for (const [name, value] of Object.entries(theme.vars)) expect(html).toContain(`"${name}":"${value}"`)
  })

  it('has none of the app in it: no preload, no viewer channel, no frame scheme and no workspace path', () => {
    const html = buildArtifactExportHtml(input())
    expect(html).not.toContain('preload')
    expect(html).not.toContain(ARTIFACT_FRAME_SCHEME)
    expect(html).not.toContain(`'${ARTIFACT_FRAME_CHANNEL}'`)
    expect(html).not.toContain('ipcRenderer')
    expect(html).not.toContain('electronAPI')
    expect(html).not.toContain('.cooperate/')
    expect(html).not.toContain(process.cwd())
    // The frame's host is a plain object the page makes itself, set before the frame's script runs.
    const page = boot(html)
    expect(page.host.onMessage).toBeTypeOf('function')
    expect(page.appended.indexOf(page.start)).toBe(page.appended.length - 1)
  })

  it('hands the frame its scripts by name: every import resolves inside the file', () => {
    const page = boot(buildArtifactExportHtml(input()))
    expect(Object.keys(page.importMap.imports).sort()).toEqual(['frame.js', 'chunks/card-CARD.js', 'chunks/chunk-SHARED.js', 'chunks/cn-CNCN.js', 'chunks/react-AAAA.js'].map(file => `artifact-frame/${file}`).sort())
    expect(page.start.textContent).toBe('import "artifact-frame/frame.js"')
    const frame = page.blobs.get(page.importMap.imports['artifact-frame/frame.js'])!
    expect(frame).toContain('from"artifact-frame/chunks/chunk-SHARED.js"')
    expect(frame).toContain('import("artifact-frame/chunks/react-AAAA.js")')
    // Text that would end a <script> element comes through exactly.
    expect(frame).toContain('const html="</script><!--";')
    expect(page.blobs.get(page.importMap.imports['artifact-frame/chunks/react-AAAA.js'])).toBe('import"artifact-frame/chunks/chunk-SHARED.js";export default 1')
    expect(page.blobs.get(page.importMap.imports['artifact-frame/chunks/card-CARD.js'])).toBe('import"artifact-frame/chunks/cn-CNCN.js"')
    for (const code of page.blobs.values()) expect(code).not.toMatch(/"\.\.?\//)
    // Tailwind runs as an ordinary script, before the frame starts.
    expect(page.classic.textContent).toBe('window.tailwindRan = "</script>"')
    expect(page.appended.indexOf(page.classic)).toBeLessThan(page.appended.indexOf(page.start))
  })

  it('keeps source that looks like markup or a replacement pattern exactly, and ends no element early', () => {
    const html = buildArtifactExportHtml(input({ label: '</title><script>alert(1)</script> & "Q3" $&' }))
    expect(html).toContain('<title>&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Q3&quot; $&amp;</title>')
    // One closing tag per script the page itself wrote: nothing inside one closes it.
    expect(scripts(html)).toHaveLength(2 + frameFilesFor(graph, 'jsx', SOURCE).length + 1)
    expect(html.match(/<\/body>/g)).toHaveLength(1)
    expect(boot(html).messages[1]).toEqual({ type: 'source', kind: 'jsx', text: SOURCE })
  })

  it('exports an HTML artifact and a broken one the same way', () => {
    const page = '<!doctype html><html><body><h1>Hi</h1><script type="application/json" id="artifact-data">{"n":1}</script></body></html>'
    expect(boot(buildArtifactExportHtml(input({ kind: 'html', source: page }))).messages[1]).toEqual({ type: 'source', kind: 'html', text: page })
    const broken = 'export default function ( { not jsx'
    expect(boot(buildArtifactExportHtml(input({ source: broken }))).messages[1]).toEqual({ type: 'source', kind: 'jsx', text: broken })
    expect(boot(buildArtifactExportHtml(input({ source: '' }))).messages[1]).toEqual({ type: 'source', kind: 'jsx', text: '' })
  })

  it('opens a link the artifact asks for in a new tab, and nothing else', () => {
    const page = boot(buildArtifactExportHtml(input()))
    page.host.send({ type: 'link', url: 'https://example.com/a' })
    page.host.send({ type: 'link', url: 'file:///etc/passwd' })
    page.host.send({ type: 'data', value: { a: 1 } })
    page.host.send({ type: 'copy', text: 'x' })
    expect(page.opened).toEqual([['https://example.com/a', '_blank', 'noopener']])
  })

  it('carries the light theme as given', () => {
    const light = { type: 'light' as const, vars: { '--background': '#ffffff', '--chart-1': '#0d9488' } }
    expect(boot(buildArtifactExportHtml(input({ theme: light }))).messages[0]).toEqual({ type: 'theme', theme: light })
  })

  it('refuses a frame page it does not know, rather than write a file that cannot render', () => {
    const page = input()
    expect(() => buildArtifactExportHtml({ ...page, frame: { ...page.frame, indexHtml: '<html><body></body></html>' } })).toThrow(/rebuild/)
  })
})

// The frame built from the current source, the way `npm run build` builds it,
// into a folder of its own, so the tests run in a tree that was never built
// and never touch dist/ (a few hundred milliseconds with esbuild).
describe('an export from the built frame', () => {
  let built = ''
  beforeAll(async () => {
    built = await buildArtifactFrame({ outDir: fsSync.mkdtempSync(path.join(os.tmpdir(), 'cooperate-artifact-frame-')) })
  }, 60_000)
  afterAll(() => { if (built) fsSync.rmSync(built, { recursive: true, force: true }) })

  const big = `import { Card, CardContent } from '@/components/ui/card'
import { Table } from '@/components/ui/table'
import { ChartContainer } from '@/components/ui/chart'
import { Bar, BarChart } from 'recharts'
import Mermaid from '@/components/mermaid'
export default () => <Card><CardContent>Northwind</CardContent></Card>`

  it('rewrites every import of every file it carries, for an artifact using shadcn, Recharts and Mermaid', async () => {
    const html = await exportArtifactHtml(built, { label: 'Vendor comparison', kind: 'jsx', source: big, theme })
    const page = boot(html)
    expect(page.messages[1]).toEqual({ type: 'source', kind: 'jsx', text: big })
    const names = new Set(Object.keys(page.importMap.imports))
    expect(names.has('artifact-frame/frame.js')).toBe(true)
    for (const [name, url] of Object.entries(page.importMap.imports)) {
      const code = page.blobs.get(url)!
      expect(code, name).not.toMatch(/(?:from|import)\s*\(?\s*"\.\.?\/[^"]+\.js"/)
      // A static import of a file the export left out could never load.
      for (const match of code.matchAll(/(?:from|import)\s*"(artifact-frame\/[^"]+)"/g)) expect(names.has(match[1]), `${name} → ${match[1]}`).toBe(true)
    }
    expect(html).not.toContain(process.cwd())
    expect(html).not.toContain(ARTIFACT_FRAME_SCHEME)
  })

  // Drag and Drop Requirements REQ-002.4, .5.
  const dragging = `import { DndContext, useDroppable } from '@dnd-kit/core'
import { SortableContext, useSortable } from '@dnd-kit/sortable'
export default () => <DndContext><SortableContext items={[]} /></DndContext>`
  const realGraph = (): FrameModuleGraph => JSON.parse(fsSync.readFileSync(path.join(built, 'modules.json'), 'utf8')) as FrameModuleGraph
  const dndKitFiles = (files: string[]): string[] => files.filter(file => /@dnd-kit\//.test(realGraph().files[file]?.source ?? ''))
  /** Every file `file` loads at once, and what those load. */
  const loadedWith = (graph: FrameModuleGraph, file: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(file)) return seen
    seen.add(file)
    for (const next of graph.files[file].imports) if (!next.lazy) loadedWith(graph, next.file, seen)
    return seen
  }

  it('Drag and drop T-U-004: an artifact importing sortable and core carries their chunks and what they load', async () => {
    const graph = realGraph()
    const files = frameFilesFor(graph, 'jsx', dragging)
    const packages = dndKitFiles(files).map(file => /@dnd-kit\/([a-z]+)\//.exec(graph.files[file].source!)![1])
    expect(packages).toEqual(expect.arrayContaining(['core', 'sortable']))
    for (const file of dndKitFiles(files)) for (const needed of loadedWith(graph, file)) expect(files, `${file} → ${needed}`).toContain(needed)
    // Naming two of the four carries those two, not the others' entry chunks.
    expect(packages).not.toContain('modifiers')
    const all = frameFilesFor(graph, 'jsx', `${dragging}\nimport { restrictToParentElement } from '@dnd-kit/modifiers'\nimport { CSS } from "@dnd-kit/utilities"`)
    expect(dndKitFiles(all).map(file => /@dnd-kit\/([a-z]+)\//.exec(graph.files[file].source!)![1]).sort()).toEqual(['core', 'modifiers', 'sortable', 'utilities'])

    const html = await exportArtifactHtml(built, { label: 'Groups', kind: 'jsx', source: dragging, theme })
    const page = boot(html)
    const names = new Set(Object.keys(page.importMap.imports))
    for (const file of dndKitFiles(files)) expect(names.has(`artifact-frame/${file}`), file).toBe(true)
    for (const [name, url] of Object.entries(page.importMap.imports)) {
      for (const match of page.blobs.get(url)!.matchAll(/(?:from|import)\s*"(artifact-frame\/[^"]+)"/g)) expect(names.has(match[1]), `${name} → ${match[1]}`).toBe(true)
    }
  })

  it('Drag and drop T-U-004: an artifact that names no dnd-kit package, or names one only in its text, carries none', () => {
    const graph = realGraph()
    expect(dndKitFiles(frameFilesFor(graph, 'jsx', 'export default () => <p>Tip</p>'))).toEqual([])
    expect(dndKitFiles(frameFilesFor(graph, 'jsx', big))).toEqual([])
    expect(dndKitFiles(frameFilesFor(graph, 'jsx', 'export default () => <p>Built with @dnd-kit/sortable and dnd-kit core</p>'))).toEqual([])
    expect(dndKitFiles(frameFilesFor(graph, 'jsx', '// uses @dnd-kit/core for dragging\nexport default () => <p>Tip</p>'))).toEqual([])
    // An HTML artifact cannot import, whatever its text says.
    expect(dndKitFiles(frameFilesFor(graph, 'html', '<script>import "@dnd-kit/core"</script>'))).toEqual([])
    // The pre-1.0 rewrite is not a library of the frame: naming it carries nothing.
    expect(dndKitFiles(frameFilesFor(graph, 'jsx', 'import { DragDropProvider } from "@dnd-kit/react"'))).toEqual([])
  })

  it('leaves Mermaid out of an artifact that does not use it', async () => {
    const small = await exportArtifactHtml(built, { label: 'Tip calculator', kind: 'jsx', source: 'export default () => <p>Tip</p>', theme })
    const large = await exportArtifactHtml(built, { label: 'Vendor comparison', kind: 'jsx', source: big, theme })
    expect(small.length).toBeLessThan(large.length / 2)
  })
})
