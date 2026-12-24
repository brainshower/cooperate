// Extensions — kit rendering in a hidden Chromium window — Phase 18.3 (REQ-022)
// Test Plan: extensions §4.3.9
// =============================================================================
// The UI kit in a real browser (Extensions REQ-022, INV-13; the unit-level half
// of T-I-003). Unit tests can't see a Content-Security-Policy violation, so
// this one serves a fixture panel through the real extension proxy with the
// real built kit and loads it in Electron's Chromium (the engine a panel runs
// in), with every request outside the proxy origin refused.
//
// Run on demand — it needs the built kit and starts Electron:
//   node scripts/buildExtensionKit.mjs
//   CATE_KIT_BROWSER=1 npx vitest run src/extension-kit/kitBrowser.test.ts --maxWorkers=2
// =============================================================================

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import path from 'path'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { readFile } from 'fs/promises'
import type { ElectronApplication, Page } from 'playwright'
import { BRAND } from '../shared/brand'
import { makeTestTemp } from '../test/testTempFolder'

const KIT_DIR = path.resolve(__dirname, '../../dist/extension-kit')
const RUN = process.env.CATE_KIT_BROWSER === '1' && existsSync(path.join(KIT_DIR, 'kit.json'))

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('../main/extensions/ExtensionManager', () => ({
  extensionManager: {
    isKnown: () => true,
    isEnabled: () => true,
    getManifest: (id: string) => ({ id, name: id, frontend: 'index.html', panels: [{ id: 'main', label: id }] }),
    ensureProvisioned: async () => state.root,
  },
}))
vi.mock('../main/extensions/installedExtensions', () => ({ installedExtensions: () => ({ installed: (id: string) => ({ id, origin: 'agent' }), filesMissing: async () => false }) }))
vi.mock('../main/extensions/ExtensionServerManager', () => ({ extensionServerManager: {} }))
vi.mock('../main/extensions/serverTunnel', () => ({ openTunnelDuplex: vi.fn() }))
vi.mock('../main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('electron', () => ({}))
vi.mock('../main/workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: '/tmp' }) }))
vi.mock('../main/runtime/runtimeManager', () => ({
  runtimes: { resolve: () => ({ id: 'local', file: { readBinary: (p: string) => readFile(p) } }) },
}))

import { getProxyOrigin, getProxyUrlFor, useExtensionKit } from '../main/extensions/proxyServer'
import { loadExtensionKit } from '../main/extensions/extensionKitServing'

// A panel as the agent writes one: plain HTML with no <head>, source files, kit imports.
const FILES: Record<string, string> = {
  'index.html': '<!doctype html>\n<html>\n<body>\n<div id="root"></div>\n<script type="module" src="./main.jsx"></script>\n</body>\n</html>\n',
  'main.jsx': `import { createRoot } from 'react-dom/client'
import { App } from './App'
import './panel.css'

createRoot(document.getElementById('root')).render(<App />)
`,
  'panel.css': '.from-panel-css { letter-spacing: 3px; }\n',
  'data.ts': `export interface Row { month: string; total: number }
export const rows: Row[] = [{ month: 'Jan', total: 3 }, { month: 'Feb', total: 8 }, { month: 'Mar', total: 5 }]
`,
  'App.tsx': `import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ChartContainer } from '@/components/ui/chart'
import { LineChart, Line, XAxis, YAxis } from 'recharts'
import { Plus } from 'lucide-react'
import { Markdown } from '@/components/markdown'
import { Mermaid } from '@/components/mermaid'
import { cn } from '@/lib/utils'
import { rows, type Row } from './data'

export function App() {
  const [count, setCount] = useState<number>(0)
  return (
    <div className={cn('p-4', 'p-6 space-y-4 from-panel-css')} data-testid="app">
      <Card>
        <CardHeader><CardTitle>Kit panel</CardTitle></CardHeader>
        <CardContent>
          <div id="swatch" className="bg-primary text-primary-foreground border">Primary</div>
          <Button id="go" onClick={() => setCount(n => n + 1)}><Plus /> Clicked {count}</Button>
          <Popover>
            <PopoverTrigger asChild><Button id="more" variant="outline">More</Button></PopoverTrigger>
            <PopoverContent><p id="popover-text">In a popover</p></PopoverContent>
          </Popover>
          <Table>
            <TableHeader><TableRow><TableHead>Month</TableHead><TableHead>Total</TableHead></TableRow></TableHeader>
            <TableBody>
              {rows.map((row: Row) => <TableRow key={row.month}><TableCell>{row.month}</TableCell><TableCell>{row.total}</TableCell></TableRow>)}
            </TableBody>
          </Table>
          <LineChart width={320} height={160} data={rows}>
            <XAxis dataKey="month" /><YAxis />
            <Line dataKey="total" stroke="var(--chart-1)" isAnimationActive={false} />
          </LineChart>
          <ChartContainer id="contained" config={{ total: { label: 'Total', color: 'var(--chart-2)' } }} className="h-40 w-80">
            <LineChart data={rows}><Line dataKey="total" stroke="var(--color-total)" isAnimationActive={false} /></LineChart>
          </ChartContainer>
          <Markdown>{'# Notes\\n\\n| a | b |\\n|---|---|\\n| 1 | 2 |\\n\\n- [x] done'}</Markdown>
          <Mermaid chart={'graph TD; A[Start] --> B[End]'} />
        </CardContent>
      </Card>
    </div>
  )
}
`,
  'menus.jsx': `import { createRoot } from 'react-dom/client'
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuItem } from '@/components/ui/context-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
const host = document.createElement('div')
document.body.prepend(host)
createRoot(host).render(<>
  <ContextMenu onOpenChange={open => host.dataset.transitions = (host.dataset.transitions || '') + (open ? 'open ' : 'closed ')}>
    <ContextMenuTrigger><button style={{width: '100%'}}>Open actions</button></ContextMenuTrigger>
    <ContextMenuContent style={{width: 280}}><ContextMenuSub>
      <ContextMenuSubTrigger>Options</ContextMenuSubTrigger>
      <ContextMenuSubContent><ContextMenuItem>Nested</ContextMenuItem></ContextMenuSubContent>
    </ContextMenuSub></ContextMenuContent>
  </ContextMenu>
  <Select><SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
    <SelectContent>{Array.from({length: 70}, (_, i) => <SelectItem key={i} value={String(i)}>Row {i}</SelectItem>)}</SelectContent>
  </Select>
</>)
`,
  // Drag and Drop T-I-004: every dnd-kit name of Requirements §6.1.1 criterion 2, each one used.
  'dragPanel.jsx': `import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { DndContext, useDraggable, useDroppable } from '@dnd-kit/core'
import { SortableContext, useSortable } from '@dnd-kit/sortable'
import { restrictToParentElement } from '@dnd-kit/modifiers'
import { CSS } from '@dnd-kit/utilities'

function Loose({ at }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: 'loose' })
  return <div ref={setNodeRef} id="loose" data-dragging={isDragging ? 'true' : undefined} {...listeners} {...attributes}
    style={{ position: 'absolute', left: at.x, top: at.y, width: 80, height: 40, touchAction: 'none', transform: CSS.Translate.toString(transform) }}>Loose</div>
}
function Row({ id }) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id })
  return <li ref={setNodeRef} data-row={id} {...attributes} {...listeners} style={{ transform: CSS.Transform.toString(transform), transition }}>Row {id}</li>
}
function Target() {
  const { setNodeRef, isOver } = useDroppable({ id: 'target' })
  return <div ref={setNodeRef} id="target" style={{ position: 'absolute', left: 300, top: 0, width: 200, height: 200 }}>{isOver ? 'over' : 'idle'}</div>
}
function Drag() {
  const [at, setAt] = useState({ x: 20, y: 20 })
  const [dropped, setDropped] = useState('')
  return (
    <DndContext modifiers={[restrictToParentElement]} onDragEnd={event => {
      setAt(now => ({ x: Math.round(now.x + event.delta.x), y: Math.round(now.y + event.delta.y) }))
      setDropped(event.over ? String(event.over.id) : 'nothing')
    }}>
      <div id="drag-area" data-at={at.x + ',' + at.y} data-dropped={dropped} style={{ position: 'relative', width: 600, height: 240 }}>
        <Target />
        <Loose at={at} />
      </div>
      <SortableContext items={['one', 'two']}><ul id="rows">{['one', 'two'].map(id => <Row key={id} id={id} />)}</ul></SortableContext>
    </DndContext>
  )
}
export function mount() {
  const host = document.createElement('div')
  host.id = 'drag-root'
  document.body.prepend(host)
  createRoot(host).render(<Drag />)
}
`,
  'usesDndReact.jsx': `import { DragDropProvider } from '@dnd-kit/react'\nexport const provider = DragDropProvider\n`,
  'usesUnknown.jsx': `import * as d3 from 'd3'\nexport const scale = d3.scaleLinear()\n`,
  'reachesOut.js': `export const reached = fetch('https://example.com/data.json').then(() => 'reached', error => 'failed: ' + error.message)\n`,
}

/** The shadcn variables the panel preload sets on <html> before first paint. */
const THEME: Record<string, string> = {
  '--background': 'rgb(20, 22, 30)', '--foreground': 'rgb(230, 232, 240)', '--card': 'rgb(30, 33, 44)', '--card-foreground': 'rgb(230, 232, 240)',
  '--popover': 'rgb(30, 33, 44)', '--popover-foreground': 'rgb(230, 232, 240)', '--primary': 'rgb(10, 120, 200)', '--primary-foreground': 'rgb(255, 255, 255)',
  '--secondary': 'rgb(50, 54, 70)', '--secondary-foreground': 'rgb(230, 232, 240)', '--muted': 'rgb(40, 44, 58)', '--muted-foreground': 'rgb(150, 156, 176)',
  '--accent': 'rgb(50, 54, 70)', '--accent-foreground': 'rgb(230, 232, 240)', '--destructive': 'rgb(220, 60, 60)', '--border': 'rgb(60, 64, 82)',
  '--input': 'rgb(60, 64, 82)', '--ring': 'rgb(10, 120, 200)', '--radius': '0.5rem',
  '--chart-1': 'rgb(240, 130, 20)', '--chart-2': 'rgb(40, 180, 120)', '--chart-3': 'rgb(120, 90, 220)', '--chart-4': 'rgb(220, 200, 40)', '--chart-5': 'rgb(220, 80, 160)',
}

// The Electron side: one hidden window, and no request leaves the proxy origin.
const ELECTRON_MAIN = `
const { app, BrowserWindow, session } = require('electron')
const origin = process.env.KIT_ORIGIN
global.refused = []
app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest((details, done) => {
    const allowed = details.url.startsWith(origin + '/') || details.url.startsWith('devtools:') || details.url === 'about:blank'
    if (!allowed) global.refused.push(details.url)
    done({ cancel: !allowed })
  })
  const window = new BrowserWindow({ show: false, width: 900, height: 1400, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  window.loadURL('about:blank')
})
app.on('window-all-closed', () => app.quit())
`

describe.skipIf(!RUN)('the UI kit in a real browser, through the real proxy and its CSP', () => {
  let tmp: string
  let app: ElectronApplication
  let page: Page
  let url: string
  const consoleErrors: string[] = []
  const pageErrors: string[] = []

  beforeAll(async () => {
    tmp = makeTestTemp('kit-browser-')
    state.root = path.join(tmp, 'panel')
    mkdirSync(state.root)
    for (const [name, content] of Object.entries(FILES)) writeFileSync(path.join(state.root, name), content)
    writeFileSync(path.join(tmp, 'main.cjs'), ELECTRON_MAIN)
    useExtensionKit(loadExtensionKit(KIT_DIR))
    url = ((await getProxyUrlFor({ extensionId: 'kit-fixture', workspaceId: 'ws-1', panelId: 'main' })) as { url: string }).url

    const { _electron } = await import('playwright')
    app = await _electron.launch({
      args: [path.join(tmp, 'main.cjs'), `--user-data-dir=${path.join(tmp, 'profile')}`],
      env: { ...process.env, KIT_ORIGIN: getProxyOrigin()!, ELECTRON_RUN_AS_NODE: '' },
    })
    page = await app.firstWindow()
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
    page.on('pageerror', error => { pageErrors.push(error.message) })
    // What the panel preload does: the theme variables and the dark class, before first paint.
    await page.addInitScript((theme: Record<string, string>) => {
      const apply = (): void => {
        for (const [name, value] of Object.entries(theme)) document.documentElement.style.setProperty(name, value)
        document.documentElement.classList.add('dark')
      }
      // At document start there is no <html> yet: set them the moment it exists.
      if (document.documentElement) apply()
      else new MutationObserver((_, observer) => { if (document.documentElement) { observer.disconnect(); apply() } }).observe(document, { childList: true })
      const violations: string[] = []
      ;(window as unknown as { violations: string[] }).violations = violations
      document.addEventListener('securitypolicyviolation', event => { violations.push(`${event.violatedDirective} ${event.blockedURI}`) })
    }, THEME)
    await page.goto(url)
  }, 60_000)

  afterAll(async () => {
    await app?.close().catch(() => undefined)
    useExtensionKit(null)
    if (tmp) rmSync(tmp, { recursive: true, force: true })
  })

  const violations = (): Promise<string[]> => page.evaluate(() => (window as unknown as { violations: string[] }).violations)
  const refused = (): Promise<string[]> => app.evaluate(() => (globalThis as unknown as { refused: string[] }).refused)

  it('T-I-003 Button, Card, Table, charts, Markdown and Mermaid render from kit imports, with no console error and no CSP violation', async () => {
    await page.waitForSelector('#go')
    await page.waitForSelector('[data-mermaid] svg', { timeout: 20_000 })
    await page.waitForSelector('[data-chart="chart-contained"] .recharts-line-curve', { timeout: 10_000 })
    await expect(page.textContent('#go')).resolves.toContain('Clicked 0')
    await page.click('#go')
    await expect(page.textContent('#go')).resolves.toContain('Clicked 1')
    await expect(page.locator('#go svg.lucide').count()).resolves.toBe(1)
    await expect(page.textContent('[data-slot="card-title"]')).resolves.toBe('Kit panel')
    await expect(page.locator('table[data-slot="table"] tbody tr').count()).resolves.toBe(3)
    await expect(page.textContent('table[data-slot="table"] tbody tr:nth-child(2)')).resolves.toBe('Feb8')
    await expect(page.locator('svg.recharts-surface .recharts-line-curve').count()).resolves.toBe(2)
    await expect(page.textContent('.artifact-markdown h1')).resolves.toBe('Notes')
    await expect(page.locator('.artifact-markdown table td').count()).resolves.toBe(2)
    await expect(page.locator('.artifact-markdown input[type="checkbox"]').count()).resolves.toBe(1)
    await expect(page.textContent('[data-mermaid] svg')).resolves.toContain('Start')

    // A trigger built from a kit Button opens its pop-up (one React, refs forwarded as in the frame).
    await page.click('#more')
    await page.waitForSelector('#popover-text')
    await expect(page.textContent('#popover-text')).resolves.toBe('In a popover')

    expect(pageErrors).toStrictEqual([])
    expect(consoleErrors).toStrictEqual([])
    await expect(violations()).resolves.toStrictEqual([])
    await expect(refused()).resolves.toStrictEqual([])
  }, 60_000)

  it('T-I-003 Tailwind classes and the theme variables are honoured, and a theme change shows at once', async () => {
    const style = (selector: string, property: string): Promise<string> =>
      page.evaluate(([s, p]) => getComputedStyle(document.querySelector(s)!).getPropertyValue(p), [selector, property])
    await expect(style('#swatch', 'background-color')).resolves.toBe('rgb(10, 120, 200)')
    await expect(style('#swatch', 'color')).resolves.toBe('rgb(255, 255, 255)')
    await expect(style('#swatch', 'border-top-color')).resolves.toBe('rgb(60, 64, 82)')
    // The Button itself, once the pointer is off it (its hover colour is a blend of --primary).
    await page.keyboard.press('Escape')
    await page.mouse.move(880, 1380)
    await expect.poll(() => style('#go', 'background-color')).toBe('rgb(10, 120, 200)')
    await expect(style('body', 'background-color')).resolves.toBe('rgb(20, 22, 30)')
    await expect(style('body', 'color')).resolves.toBe('rgb(230, 232, 240)')
    await expect(style('[data-slot="card"]', 'background-color')).resolves.toBe('rgb(30, 33, 44)')
    await expect(style('[data-testid="app"]', 'padding-left')).resolves.toBe('24px')
    // The panel's own stylesheet, imported from a module.
    await expect(style('[data-testid="app"]', 'letter-spacing')).resolves.toBe('3px')
    await expect(style('.recharts-line-curve', 'stroke')).resolves.toBe('rgb(240, 130, 20)')
    await expect(style('[data-chart="chart-contained"] .recharts-line-curve', 'stroke')).resolves.toBe('rgb(40, 180, 120)')

    await page.evaluate(() => { document.documentElement.style.setProperty('--primary', 'rgb(200, 30, 90)') })
    await expect(style('#swatch', 'background-color')).resolves.toBe('rgb(200, 30, 90)')
    await page.evaluate(() => { document.documentElement.style.setProperty('--primary', 'rgb(10, 120, 200)') })
    expect(consoleErrors).toStrictEqual([])
  })

  it('T-I-003 a library outside the kit fails with an error that names it', async () => {
    const before = pageErrors.length
    const message = await page.evaluate(`import(new URL('./usesUnknown.jsx', location.href).href).then(() => 'loaded', error => String(error.message))`)
    const expected = `module not available: d3. Extensions can only use the libraries bundled with ${BRAND.name}.`
    expect(message).toBe(expected)
    // As a page script, the same failure reaches the console.
    await page.evaluate(() => {
      const script = document.createElement('script')
      script.type = 'module'
      script.src = './usesUnknown.jsx?again'
      document.body.appendChild(script)
    })
    await expect.poll(() => pageErrors.slice(before)).toContain(expected)
  })

  // Drag and Drop REQ-002.2, .3 (its T-I-004).
  it('Drag and drop T-I-004: a panel importing every dnd-kit name renders and drags, with no console error, no CSP violation and no refused request', async () => {
    const [errorsBefore, consoleBefore] = [pageErrors.length, consoleErrors.length]
    await expect(page.evaluate(`import(new URL('./dragPanel.jsx', location.href).href).then(module => { module.mount(); return 'mounted' }, error => String(error.message))`)).resolves.toBe('mounted')
    await page.waitForSelector('#loose')
    // Each hook ran against the page's one React: two copies would have thrown here.
    await expect(page.getAttribute('#loose', 'role')).resolves.toBe('button')
    await expect(page.textContent('#target')).resolves.toBe('idle')
    await expect(page.locator('#rows [data-row]').count()).resolves.toBe(2)
    await expect(page.getAttribute('#rows [data-row="one"]', 'aria-roledescription')).resolves.toBe('sortable')

    // A real drag: onto the droppable, by the distance the pointer moved.
    const box = (await page.locator('#loose').boundingBox())!
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 150, from.y + 30, { steps: 10 })
    await page.mouse.move(from.x + 320, from.y + 60, { steps: 10 })
    await expect(page.getAttribute('#loose', 'data-dragging')).resolves.toBe('true')
    await expect(page.textContent('#target')).resolves.toBe('over')
    await page.mouse.up()
    await expect.poll(() => page.getAttribute('#drag-area', 'data-at')).toBe('340,80')
    await expect(page.getAttribute('#drag-area', 'data-dropped')).resolves.toBe('target')
    await expect(page.getAttribute('#loose', 'data-dragging')).resolves.toBeNull()
    // The modifier from @dnd-kit/modifiers holds: dragged far past the area's edge, it stops at it.
    const again = (await page.locator('#loose').boundingBox())!
    await page.mouse.move(again.x + 40, again.y + 20)
    await page.mouse.down()
    await page.mouse.move(again.x + 400, again.y + 20, { steps: 10 })
    await page.mouse.move(again.x + 900, again.y + 20, { steps: 10 })
    await page.mouse.up()
    await expect.poll(() => page.getAttribute('#drag-area', 'data-at')).toBe('520,80')

    expect(pageErrors.slice(errorsBefore)).toStrictEqual([])
    expect(consoleErrors.slice(consoleBefore)).toStrictEqual([])
    await expect(violations()).resolves.toStrictEqual([])
    await expect(refused()).resolves.toStrictEqual([])
    await page.evaluate(() => document.getElementById('drag-root')?.remove())
  }, 60_000)

  it('Drag and drop T-I-004: the pre-1.0 dnd-kit rewrite is not in the kit, and fails with an error that names it', async () => {
    const before = pageErrors.length
    const expected = `module not available: @dnd-kit/react. Extensions can only use the libraries bundled with ${BRAND.name}.`
    await expect(page.evaluate(`import(new URL('./usesDndReact.jsx', location.href).href).then(() => 'loaded', error => String(error.message))`)).resolves.toBe(expected)
    await page.evaluate(() => {
      const script = document.createElement('script')
      script.type = 'module'
      script.src = './usesDndReact.jsx?again'
      document.body.appendChild(script)
    })
    await expect.poll(() => pageErrors.slice(before)).toContain(expected)
    await expect(refused()).resolves.toStrictEqual([])
  })

  it('T-I-003 the panel cannot reach the network (INV-13)', async () => {
    const before = consoleErrors.length
    const outcome = await page.evaluate(`import(new URL('./reachesOut.js', location.href).href).then(module => module.reached)`)
    expect(outcome).toMatch(/^failed: /)
    await expect.poll(violations).toContain('connect-src https://example.com/data.json')
    expect(consoleErrors.slice(before).join('\n')).toMatch(/example\.com.*Content Security Policy|Content Security Policy.*example\.com/s)
    // A script from elsewhere and inline script are refused too.
    const scripts = await page.evaluate(`(async () => {
      const inline = document.createElement('script')
      inline.textContent = 'window.inlineRan = true'
      document.body.appendChild(inline)
      const remote = await import('https://example.com/lib.js').then(() => 'loaded', () => 'refused')
      let evaluated = 'refused'
      try { evaluated = String(new Function('return "ran"')()) } catch { /* refused */ }
      return { inline: window.inlineRan === true, remote, evaluated }
    })()`)
    expect(scripts).toStrictEqual({ inline: false, remote: 'refused', evaluated: 'refused' })
    // The CSP stopped each one before a request was made.
    await expect(refused()).resolves.toStrictEqual([])
  })
  // Chromium supplies the actual layout. The host scale is applied outside
  // this viewport, so multiply guest widths by it to compare screen sizes.
  it('T-I-003 zoom closes the context menu and submenu, and reopening preserves their screen widths', async () => {
    await page.goto(url)
    await page.evaluate(`import('./menus.jsx').then(() => true)`)
    const zoom = (scale: number) => page.evaluate(z => {
      document.documentElement.style.setProperty('--cooperate-canvas-zoom', String(z))
      window.dispatchEvent(new Event('cooperate:canvas-zoom-changed'))
    }, scale)
    const transitions = () => page.evaluate(() => document.querySelector<HTMLElement>('[data-transitions]')?.dataset.transitions?.trim())
    await zoom(0.5)
    await page.getByRole('button', { name: 'Open actions' }).click({ button: 'right' })
    const menu = page.getByRole('menu').filter({ hasText: 'Options' })
    const bounds = (el: Element) => {
      const r = el.getBoundingClientRect()
      return { width: Math.round(r.width), inside: r.x >= -1 && r.y >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 }
    }
    await expect.poll(() => menu.evaluate(bounds)).toStrictEqual({ width: 560, inside: true })
    await page.getByRole('menuitem', { name: 'Options' }).press('ArrowRight')
    const sub = page.getByRole('menu').filter({ hasText: 'Nested' })
    await expect.poll(() => sub.evaluate(bounds)).toStrictEqual({ width: 256, inside: true })
    await zoom(2)
    await expect.poll(() => page.getByRole('menu').count()).toBe(0)
    await expect.poll(transitions).toBe('open closed')
    await page.getByRole('button', { name: 'Open actions' }).click({ button: 'right', position: { x: 40, y: 8 } })
    await page.getByRole('menuitem', { name: 'Options' }).press('ArrowRight')
    await expect.poll(() => sub.evaluate(bounds)).toStrictEqual({ width: 64, inside: true })
    await expect.poll(() => menu.evaluate(bounds)).toStrictEqual({ width: 140, inside: true })
    await zoom(0.5)
    await expect.poll(() => page.getByRole('menu').count()).toBe(0)
    await expect.poll(transitions).toBe('open closed open closed')
    await page.getByRole('button', { name: 'Open actions' }).click({ button: 'right' })
    await menu.waitFor()
    await page.keyboard.press('Escape')
    await expect.poll(transitions).toBe('open closed open closed open closed')
  }, 15000)

  it('T-I-003 a tall select list fits the guest and its last option stays reachable', async () => {
    await page.goto(url)
    await page.evaluate(`import('./menus.jsx').then(() => true)`)
    await page.evaluate(() => document.documentElement.style.setProperty('--cooperate-canvas-zoom', '0.5'))
    const trigger = page.getByRole('combobox')
    await trigger.click()
    const list = page.getByRole('listbox')
    await list.waitFor()
    await expect.poll(() => list.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight)).toBe(true)
    await expect.poll(() => page.getByRole('option', { name: 'Row 0', exact: true }).evaluate(el => el === document.activeElement)).toBe(true)
    await page.keyboard.press('End')
    const last = page.getByRole('option', { name: 'Row 69' })
    await expect.poll(() => last.evaluate(el => el === document.activeElement && el.getBoundingClientRect().bottom <= innerHeight)).toBe(true)
    await page.keyboard.press('Enter')
    await expect.poll(() => trigger.textContent()).toContain('Row 69')
  }, 15000)

})
