// Artifacts — the frame's isolation, bundled libraries, run-time errors and off-screen screenshots — Phase 18, stage 2-artifacts, 2a (REQ-002, REQ-003, REQ-006, REQ-013)
// Test Plan: artifacts §4.1.2, §4.1.3, §4.1.6, §4.3.3
// Frame isolation, libraries and screenshots in a real Electron webview
// (T-I-001 – T-I-010, T-I-013 – T-I-017). Artifacts are created through the real
// `cooperate artifact` CLI, written to the returned file, then shown or screenshotted.
// Frames are inspected through Electron's own webContents. Each test has its own
// app (board-test fixture).
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createSocket } from 'node:dgram'
import { createServer, type AddressInfo } from 'node:net'
import path from 'node:path'
import { test, expect } from './fixtures/board-test'
import type { BoardFixture } from './fixtures/board'
import { runCate } from './fixtures/workspace-cli-terminal'
import { focusPanel } from './fixtures/faux-pi'
import { viewerPanels } from './fixtures/artifact'
import { ARTIFACT_FRAME_PARTITION } from '../src/shared/artifacts'

const VENDORS = `import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ChartContainer } from "@/components/ui/chart"
import { Bar, BarChart, XAxis } from "recharts"
const rows = [{ name: "Northwind", price: 120 }, { name: "Acme", price: 95 }, { name: "Globex", price: 140 }]
export default function Vendors() {
  return <div className="grid gap-4 p-4">
    <Card><CardHeader><CardTitle>Vendor comparison</CardTitle></CardHeader><CardContent>
      <Table><TableHeader><TableRow><TableHead>Vendor</TableHead><TableHead>Price</TableHead></TableRow></TableHeader>
      <TableBody>{rows.map(r => <TableRow key={r.name}><TableCell>{r.name}</TableCell><TableCell>{r.price}</TableCell></TableRow>)}</TableBody></Table>
    </CardContent></Card>
    <ChartContainer config={{ price: { label: "Price", color: "var(--chart-1)" } }} className="h-48 w-full">
      <BarChart data={rows}><XAxis dataKey="name" /><Bar dataKey="price" fill="var(--color-price)" /></BarChart>
    </ChartContainer>
  </div>
}`
const DOCS = `import { Markdown } from "@/components/markdown"
export default function Docs() { return <div className="p-4"><Markdown>{"## Plan\\n\\n- **one**\\n\\n\`\`\`mermaid\\ngraph LR; A-->B\\n\`\`\`"}</Markdown></div> }`
const NETWORK = `export default function Network() {
  fetch("https://example.com/data.json").catch(e => console.error("fetch failed: " + e.message))
  try { new WebSocket("wss://example.com/socket") } catch (e) { console.error("socket failed: " + e.message) }
  return <div className="p-4"><h1>Network</h1><img src="https://example.com/logo.png" alt="logo" /></div>
}`
const ESCAPE = `export default function Escape() {
  const results = { open: String(window.open("https://example.com")), confirm: String(confirm("x")), prompt: String(prompt("y")), alert: String(alert("z")),
    cate: typeof window.cooperate, electronAPI: typeof window.electronAPI, require: typeof require }
  return <div className="p-4"><pre id="results">{JSON.stringify(results)}</pre>
    <a id="download" href="data:text/plain,hello" download="x.txt">download</a>
    <a id="link" href="https://example.com/">link</a></div>
}`
/** Tries WebRTC every way a page can: the window's own constructor, one taken
 *  from a blank child frame, and one from a frame hidden from the page's own
 *  watch. Each attempt names a STUN (UDP) and a TURN (TCP) server. */
const webrtcProbe = (udpPort: number, tcpPort: number) => `import { useEffect, useState } from "react"
export default function Probe() {
  const results = { type: typeof RTCPeerConnection, legacy: typeof webkitRTCPeerConnection, channel: typeof RTCDataChannel }
  const attempt = (name, Peer) => {
    try {
      const pc = new Peer({ iceServers: [{ urls: "stun:127.0.0.1:${udpPort}" }, { urls: "turn:127.0.0.1:${tcpPort}?transport=tcp", username: "u", credential: "p" }] })
      pc.createDataChannel("x")
      pc.createOffer().then(offer => pc.setLocalDescription(offer))
      results[name] = "started"
    } catch (error) { results[name] = "refused" }
  }
  attempt("own", window.RTCPeerConnection)
  const child = document.createElement("iframe")
  document.body.appendChild(child)
  attempt("child", child.contentWindow && child.contentWindow.RTCPeerConnection)
  const [media, setMedia] = useState("pending")
  useEffect(() => {
    // Later, with the page quiet: a frame inside a shadow tree attached with a
    // child frame's own attachShadow, so nothing the page watches sees it arrive.
    const helper = document.createElement("iframe")
    document.body.appendChild(helper)
    const root = helper.contentWindow.Element.prototype.attachShadow.call(document.getElementById("holder"), { mode: "closed" })
    helper.remove()
    setTimeout(() => {
      const hidden = document.createElement("iframe")
      root.appendChild(hidden)
      attempt("hidden", hidden.contentWindow && hidden.contentWindow.RTCPeerConnection)
      window.__hidden = results.hidden
    }, 400)
    const devices = navigator.mediaDevices
    if (!devices || !devices.getUserMedia) { setMedia("unavailable"); return }
    devices.getUserMedia({ audio: true }).then(() => setMedia("granted"), () => setMedia("refused"))
  }, [])
  return <div><div id="holder" /><pre id="results">{JSON.stringify({ ...results, media })}</pre></div>
}`
const THROWS = `export default function Throws() { throw new Error("Render exploded") }`
const BLANK = `export default function Blank() { return null }`
/** A broken artifact's reload by itself, until it renders again. */
const RELOADED_MS = 15_000
const BREAKS_LATER = `import { useState } from "react"
export default function BreaksLater() {
  const [rows, setRows] = useState([1, 2])
  return <div><p>Rows {rows.length}</p>
    <button id="ok" onClick={() => { throw new Error("Handler exploded") }}>Handler</button>
    <button id="break" onClick={() => setRows(undefined)}>Break</button></div>
}`
const PLAIN = `<html><head><style>.big { font-size: 20px }</style></head><body>
<h2 class="big text-primary p-4">Plain HTML</h2>
<script type="application/json" id="artifact-data">{"n":1}</script>
<p id="out"></p>
<script>document.getElementById("out").textContent = "n=" + window.artifactData.get().n + " react=" + (typeof React) + " card=" + (typeof Card)</script>
</body></html>`

/** Every bundled shadcn component, by the name an artifact imports it under. */
const BUNDLED = (JSON.parse(readFileSync(path.resolve('src/artifact-frame/shadcn/upstream.json'), 'utf8')) as { files: Array<{ name: string; file: string }> })
  .files.filter(entry => entry.file.startsWith('ui/')).map(entry => entry.name)
/** Imports all of them and renders the ones that draw without being opened. */
const GALLERY = `${BUNDLED.map((name, index) => `import * as M${index} from "@/components/ui/${name}"`).join('\n')}
import { useState } from "react"
import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "@/components/ui/accordion"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Breadcrumb, BreadcrumbList, BreadcrumbItem, BreadcrumbPage } from "@/components/ui/breadcrumb"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Calendar } from "@/components/ui/calendar"
import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious } from "@/components/ui/carousel"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from "@/components/ui/command"
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Pagination, PaginationContent, PaginationItem, PaginationLink } from "@/components/ui/pagination"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { Toggle } from "@/components/ui/toggle"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
const modules = [${BUNDLED.map((_, index) => `M${index}`).join(', ')}]
const names = ${JSON.stringify(BUNDLED)}
export default function Gallery() {
  const [day, setDay] = useState(new Date(2026, 10, 12))
  const [size, setSize] = useState("m")
  const empty = names.filter((name, index) => Object.keys(modules[index]).filter(key => key !== "default" && key !== "__esModule").length === 0)
  return <div className="p-4 space-y-4">
    <h1 id="loaded">Gallery {names.length} loaded, {empty.length} empty{empty.length ? ": " + empty.join(",") : ""}</h1>
    <Breadcrumb><BreadcrumbList><BreadcrumbItem><BreadcrumbPage>Parts</BreadcrumbPage></BreadcrumbItem></BreadcrumbList></Breadcrumb>
    <Accordion type="single" collapsible defaultValue="a"><AccordionItem value="a"><AccordionTrigger>Section</AccordionTrigger><AccordionContent>Accordion body</AccordionContent></AccordionItem></Accordion>
    <Avatar><AvatarFallback>MK</AvatarFallback></Avatar>
    <ButtonGroup><Button variant="outline">One</Button><Button variant="outline">Two</Button></ButtonGroup>
    <Calendar mode="single" selected={day} onSelect={next => next && setDay(next)} defaultMonth={new Date(2026, 10, 1)} />
    <p id="day">day {day.getDate()}</p>
    <Command className="border rounded-md"><CommandInput placeholder="Find" /><CommandList><CommandEmpty>None</CommandEmpty><CommandGroup><CommandItem>Alpha</CommandItem><CommandItem>Beta</CommandItem></CommandGroup></CommandList></Command>
    <Empty><EmptyHeader><EmptyTitle>Nothing here</EmptyTitle></EmptyHeader></Empty>
    <div className="px-12"><Carousel id="slides" className="w-64"><CarouselContent>{["Slide one", "Slide two", "Slide three"].map(text => <CarouselItem key={text}><div className="h-16 border p-2">{text}</div></CarouselItem>)}</CarouselContent><CarouselPrevious /><CarouselNext /></Carousel></div>
    <ResizablePanelGroup orientation="horizontal" id="panes" className="h-16 w-80 border"><ResizablePanel defaultSize="30%" id="pane-left">Left</ResizablePanel><ResizableHandle withHandle /><ResizablePanel id="pane-right">Right</ResizablePanel></ResizablePanelGroup>
    <Field><FieldLabel htmlFor="name">Name</FieldLabel><Input id="name" /></Field>
    <Kbd>K</Kbd>
    <Pagination><PaginationContent><PaginationItem><PaginationLink href="#" isActive>1</PaginationLink></PaginationItem></PaginationContent></Pagination>
    <RadioGroup value={size} onValueChange={setSize}><RadioGroupItem value="s" id="size-s" /><RadioGroupItem value="m" id="size-m" /></RadioGroup>
    <p id="size">size {size}</p>
    <ScrollArea className="h-10 w-40 border"><div className="h-40">Scrolls</div></ScrollArea>
    <Skeleton className="h-4 w-24" />
    <Spinner />
    <Textarea id="notes" defaultValue="Notes" />
    <Toggle aria-label="Bold">B</Toggle>
    <ToggleGroup type="single" defaultValue="l"><ToggleGroupItem value="l">Left</ToggleGroupItem><ToggleGroupItem value="r">Right</ToggleGroupItem></ToggleGroup>
  </div>
}`
/** A field that suggests while typing, and a menu: both built from bundled
 *  components, so their lists are drawn inside the artifact. */
const AISLES = `import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
const aisles = ["Produce", "Aisle 1 · Dairy", "Aisle 2 · Bakery", "Aisle 4 · Pasta & Grains"]
export default function Aisles() {
  const [open, setOpen] = useState(false)
  const [aisle, setAisle] = useState("")
  const [action, setAction] = useState("none")
  return <div className="p-4 space-y-4">
    <h1>Aisles</h1>
    <div style={{ marginLeft: 120, marginTop: 40 }}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild><Button id="aisle" variant="outline" role="combobox" aria-expanded={open} className="w-56 justify-between">{aisle || "Aisle"}</Button></PopoverTrigger>
        <PopoverContent id="aisle-list" className="w-56 p-0" align="start">
          <Command><CommandInput id="aisle-search" placeholder="Search aisles" /><CommandList><CommandEmpty>No aisle</CommandEmpty>
            <CommandGroup>{aisles.map(name => <CommandItem key={name} value={name} onSelect={() => { setAisle(name); setOpen(false) }}>{name}</CommandItem>)}</CommandGroup>
          </CommandList></Command>
        </PopoverContent>
      </Popover>
    </div>
    <p id="picked">picked {aisle || "nothing"}</p>
    <DropdownMenu><DropdownMenuTrigger asChild><Button id="more" variant="outline">More</Button></DropdownMenuTrigger>
      <DropdownMenuContent id="more-list"><DropdownMenuItem onSelect={() => setAction("cleared")}>Uncheck all</DropdownMenuItem></DropdownMenuContent>
    </DropdownMenu>
    <p id="action">action {action}</p>
  </div>
}`

async function createArtifact(f: BoardFixture, label: string, text: string, kind: 'jsx' | 'html' = 'jsx'): Promise<{ id: string; file: string }> {
  const created = JSON.parse(await runCate(f.page, f.terminal, 'artifact', 'create', label, ...(kind === 'html' ? ['--kind', 'html'] : []), '--json')) as { id: string; file: string }
  writeFileSync(path.join(f.workspace, created.file), text)
  return created
}

async function screenshot(f: BoardFixture, id: string, ...extra: string[]) {
  return JSON.parse(await runCate(f.page, f.terminal, 'artifact', 'screenshot', id, ...extra, '--json')) as {
    path: string; width: number; height: number; errors: Array<{ message: string; line?: number }>; loadFailures: string[]; outline: string; blank?: true; timedOut: boolean
  }
}

/** Evaluate inside the open viewer's frame (the only cooperate-artifact guest). */
async function inFrame<T>(f: BoardFixture, code: string): Promise<T> {
  return f.app.evaluate(async ({ webContents }, source) => {
    const frame = webContents.getAllWebContents().find(contents => contents.getType() === 'webview' && contents.getURL().startsWith('cooperate-artifact://'))
    if (!frame) throw new Error('no artifact frame open')
    return frame.executeJavaScript(source)
  }, code) as Promise<T>
}

async function openAndWait(f: BoardFixture, id: string, text: string): Promise<void> {
  await runCate(f.page, f.terminal, 'artifact', 'open', id)
  await expect.poll(() => inFrame<string>(f, 'document.getElementById("artifact-root").innerText').catch(() => ''), { timeout: 20_000 }).toContain(text)
}

function viewerCount(f: BoardFixture): Promise<number> {
  return f.page.evaluate(() => Object.values(window.__cateE2E!.nodes()).length)
}

test('T-I-001 network requests from an artifact all fail and are recorded', async ({ boardFixture: f }) => {
  const { id } = await createArtifact(f, 'Network', NETWORK)
  const shot = await screenshot(f, id)
  // A request the frame's CSP refuses first shows as a console error; one the
  // session's request filter cancels is a load failure. Each of the three lands in one.
  const recorded = [...shot.loadFailures, ...shot.errors.map(error => error.message)].join('\n')
  expect({
    fetch: /data\.json|fetch failed/.test(recorded),
    webSocket: /wss:\/\/example\.com\/socket|socket failed/.test(recorded),
    image: /logo\.png/.test(recorded),
  }, recorded).toEqual({ fetch: true, webSocket: true, image: true })
})

test('T-I-013 WebRTC cannot reach the network from an artifact, and the attempt is recorded', async ({ boardFixture: f }) => {
  // Listeners an escaping artifact would reach: STUN arrives over UDP, TURN over TCP.
  const udp = createSocket('udp4')
  const tcp = createServer(socket => { connections += 1; socket.destroy() })
  let packets = 0
  let connections = 0
  udp.on('message', () => { packets += 1 })
  await new Promise<void>(resolve => udp.bind(0, '127.0.0.1', resolve))
  await new Promise<void>(resolve => tcp.listen(0, '127.0.0.1', resolve))
  try {
    const { id } = await createArtifact(f, 'Probe', webrtcProbe(udp.address().port, (tcp.address() as AddressInfo).port))
    // Off screen first (the agent's check), then in an open viewer: both run the same frame.
    const shot = await screenshot(f, id)
    await openAndWait(f, id, '"media":"')
    await expect.poll(() => inFrame<string>(f, 'document.getElementById("results").textContent')).not.toContain('pending')
    const results = JSON.parse(await inFrame<string>(f, 'document.getElementById("results").textContent')) as Record<string, string>
    expect.soft(results).toMatchObject({ type: 'undefined', legacy: 'undefined', channel: 'undefined', own: 'refused' })
    expect.soft(['refused', 'unavailable']).toContain(results.media)
    expect.soft(await inFrame<string>(f, 'typeof RTCPeerConnection')).toBe('undefined')
    await expect.poll(() => inFrame<string>(f, 'window.__hidden || ""')).not.toBe('')
    // The two deeper attempts really started (a fresh frame's own constructor), so
    // zero packets below means they were stopped, not that they never ran.
    expect(results.child, 'the child frame\'s attempt').toBe('started')
    expect(await inFrame<string>(f, 'window.__hidden'), 'the hidden frame\'s attempt').toBe('started')
    // Packets that must never arrive have no signal: give a leaking attempt time to reach the listeners.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- waits for the absence of STUN/TURN traffic; nothing signals it
    await f.page.waitForTimeout(3000)
    expect.soft(packets, 'STUN packets that left the frame').toBe(0)
    expect.soft(connections, 'TURN connections that left the frame').toBe(0)
    expect([...shot.loadFailures, ...shot.errors.map(error => error.message)].join('\n')).toContain('RTCPeerConnection')
  } finally {
    udp.close()
    tcp.close()
  }
})

test('T-I-002 the frame has no window.cooperate, electronAPI or require', async ({ boardFixture: f }) => {
  const { id } = await createArtifact(f, 'Escape', ESCAPE)
  await openAndWait(f, id, '"cate"')
  const results = JSON.parse(await inFrame<string>(f, 'document.getElementById("results").textContent')) as Record<string, string>
  expect(results).toMatchObject({ cate: 'undefined', electronAPI: 'undefined', require: 'undefined' })
})

test('T-I-003 popups, dialogs, downloads and top navigation do nothing', async ({ boardFixture: f }) => {
  const { id } = await createArtifact(f, 'Escape', ESCAPE)
  await openAndWait(f, id, '"open"')
  const results = JSON.parse(await inFrame<string>(f, 'document.getElementById("results").textContent')) as Record<string, string>
  expect(results).toMatchObject({ open: 'null', confirm: 'false', prompt: 'null', alert: 'undefined' })
  const windowsBefore = await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  // Downloads go to a folder of this test's own. Two guards keep it empty: the frame
  // cancels a click on an `<a download>` (src/artifact-frame/main.tsx:40), and main
  // cancels any download the frame's session starts (its `will-download` handler,
  // src/main/artifacts/artifactFrameProtocol.ts). A download that got past both would
  // ask where to save; the listener below answers with that folder, so it lands there.
  const downloads = path.join(f.userData, 'test-downloads')
  mkdirSync(downloads)
  await f.app.evaluate(({ app, session }, { folder, partition }) => {
    app.setPath('downloads', folder)
    const state = globalThis as unknown as { __frameDownloads: string[] }
    state.__frameDownloads = []
    session.fromPartition(partition).on('will-download', (_event, item) => {
      state.__frameDownloads.push(item.getURL())
      item.setSavePath(`${folder}/${item.getFilename() || 'download'}`)
    })
  }, { folder: downloads, partition: ARTIFACT_FRAME_PARTITION })

  await test.step('the artifact clicks its download link and navigates to a blob', async () => {
    await inFrame(f, 'document.getElementById("download").click(); location.href = URL.createObjectURL(new Blob(["x"], { type: "application/octet-stream" })); true')
    // A refused download leaves nothing to wait on: give an allowed one time to be written.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- waits for a download that must not happen; nothing signals its absence
    await f.page.waitForTimeout(500)
  })

  await test.step('the artifact navigates itself and the top window away', async () => {
    await inFrame(f, 'location.href = "https://example.com/"; window.top.location = "https://example.com/"; true')
    // A refused navigation leaves nothing to wait on: give an allowed one time to start.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- waits for a navigation that must not happen; nothing signals its absence
    await f.page.waitForTimeout(500)
  })

  expect(await inFrame<string>(f, 'location.href')).toMatch(/^cooperate-artifact:\/\/frame\//)
  expect(await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(windowsBefore)
  expect(await inFrame<string>(f, 'document.getElementById("results") ? "still here" : "gone"')).toBe('still here')
  // REQ-002.6: nothing is saved.
  expect(readdirSync(downloads)).toEqual([])
  expect(await f.app.evaluate(() => (globalThis as unknown as { __frameDownloads: string[] }).__frameDownloads), 'downloads the frame\'s session started').toEqual([])
})

test('T-I-004 shadcn Card, Table and a Recharts chart render offline', async ({ boardFixture: f }) => {
  const { id } = await createArtifact(f, 'Vendor comparison', VENDORS)
  await openAndWait(f, id, 'Northwind')
  expect(await inFrame<number>(f, 'document.querySelectorAll("[data-slot=card]").length')).toBeGreaterThan(0)
  expect(await inFrame<number>(f, 'document.querySelectorAll("table [data-slot=table-cell], table td").length')).toBeGreaterThanOrEqual(6)
  await expect.poll(() => inFrame<number>(f, 'document.querySelectorAll(".recharts-bar-rectangle, .recharts-rectangle").length'), { timeout: 10_000 }).toBeGreaterThan(0)
})

test('T-I-014 every bundled shadcn component loads in the frame, and the ones that draw at once render and work', async ({ boardFixture: f }) => {
  expect(BUNDLED.length).toBeGreaterThanOrEqual(53)
  const { id } = await createArtifact(f, 'Gallery', GALLERY)
  await openAndWait(f, id, 'Gallery')
  // Each of them loaded its own chunk and exports something.
  expect(await inFrame<string>(f, 'document.getElementById("loaded").textContent')).toBe(`Gallery ${BUNDLED.length} loaded, 0 empty`)
  await expect(f.page.locator('[data-artifact-viewer]')).toHaveAttribute('data-artifact-status', 'ready')
  for (const slot of ['carousel', 'carousel-item', 'resizable-panel-group', 'resizable-panel', 'resizable-handle', 'accordion', 'avatar', 'breadcrumb', 'button-group', 'calendar', 'command', 'empty', 'field', 'kbd', 'pagination', 'radio-group', 'scroll-area', 'skeleton', 'textarea', 'toggle', 'toggle-group']) {
    expect(await inFrame<number>(f, `document.querySelectorAll('[data-slot="${slot}"]').length`), slot).toBeGreaterThan(0)
  }
  expect(await inFrame<string>(f, 'document.getElementById("artifact-root").innerText')).toContain('Accordion body')
  // The calendar shows November 2026 and picks a day; the radio group changes its value.
  expect(await inFrame<string>(f, 'document.querySelector("[data-slot=calendar]").innerText')).toContain('November 2026')
  await inFrame(f, `[...document.querySelectorAll('[data-slot="calendar"] button')].find(button => button.textContent.trim() === '20').click()`)
  await expect.poll(() => inFrame<string>(f, 'document.getElementById("day").textContent')).toBe('day 20')
  await inFrame(f, 'document.getElementById("size-s").click()')
  await expect.poll(() => inFrame<string>(f, 'document.getElementById("size").textContent')).toBe('size s')
  // The carousel moves to its next slide; the split panes are laid out side by side at the sizes asked for.
  const slide = () => inFrame<number>(f, `Math.round(document.querySelectorAll('#slides [data-slot="carousel-item"]')[1].getBoundingClientRect().left - document.querySelector('#slides [data-slot="carousel-content"]').getBoundingClientRect().left)`)
  expect(await slide()).toBeGreaterThan(100)
  expect(await inFrame<boolean>(f, `document.querySelector('#slides [data-slot="carousel-previous"]').disabled`)).toBe(true)
  await inFrame(f, `document.querySelector('#slides [data-slot="carousel-next"]').click()`)
  await expect.poll(slide, { timeout: 10_000 }).toBeLessThan(20)
  await expect.poll(() => inFrame<boolean>(f, `document.querySelector('#slides [data-slot="carousel-previous"]').disabled`)).toBe(false)
  const panes = await inFrame<{ left: number; right: number; total: number; sameRow: boolean }>(f, `(() => { const r = id => document.getElementById(id).getBoundingClientRect(); const l = r('pane-left'), rt = r('pane-right'); return { left: l.width, right: rt.width, total: r('panes').width, sameRow: Math.abs(l.top - rt.top) < 1 && rt.left > l.left } })()`)
  expect(panes.sameRow).toBe(true)
  expect(panes.left / panes.total).toBeGreaterThan(0.25)
  expect(panes.left / panes.total).toBeLessThan(0.35)
  expect(panes.right).toBeGreaterThan(panes.left)
  // Theme colours reach them: the calendar's chosen day uses the theme's primary colour.
  const colours = await inFrame<{ chosen: string; primary: string }>(f, `(() => {
    const probe = document.createElement('i'); probe.style.background = 'var(--primary)'; document.body.append(probe)
    const primary = getComputedStyle(probe).backgroundColor; probe.remove()
    const chosen = [...document.querySelectorAll('[data-slot="calendar"] button')].find(button => button.textContent.trim() === '20')
    return { chosen: getComputedStyle(chosen).backgroundColor, primary }
  })()`)
  expect(colours.chosen).toBe(colours.primary)
  const shot = await screenshot(f, id)
  expect(shot.errors).toEqual([])
  expect(shot.loadFailures).toEqual([])
})

test('T-I-015 a suggest-as-you-type field and a menu built from bundled components open inside the artifact, directly under their fields, also on a zoomed canvas', async ({ boardFixture: f }) => {
  const { id } = await createArtifact(f, 'Aisles', AISLES)
  await openAndWait(f, id, 'Aisles')
  // The zoom the misplaced native pop-up was reported at. Each test has its own app, so it is not put back.
  await f.page.evaluate(() => window.__cateE2E!.setZoom(1.36))
  const rect = (selector: string) => inFrame<{ left: number; top: number; bottom: number; width: number; height: number } | null>(f, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, bottom: r.bottom, width: r.width, height: r.height } })()`)
  expect(await rect('#aisle-list')).toBeNull()
  await inFrame(f, 'document.getElementById("aisle").click()')
  await expect.poll(() => rect('#aisle-list'), { timeout: 10_000 }).not.toBeNull()
  // The list is an element of the artifact's own page: under its field, aligned with it, and themed.
  const field = (await rect('#aisle'))!
  // Placed once measured (it starts off-screen for a frame).
  await expect.poll(async () => (await rect('#aisle-list'))!.top, { timeout: 10_000 }).toBeGreaterThanOrEqual(field.bottom - 1)
  const list = (await rect('#aisle-list'))!
  expect(list.top - field.bottom).toBeLessThan(16)
  expect(Math.abs(list.left - field.left)).toBeLessThan(2)
  expect(Math.round(list.width)).toBe(224)
  const paint = await inFrame<{ list: string; popover: string }>(f, `(() => {
    const probe = document.createElement('i'); probe.style.background = 'var(--popover)'; document.body.append(probe)
    const popover = getComputedStyle(probe).backgroundColor; probe.remove()
    return { list: getComputedStyle(document.getElementById('aisle-list')).backgroundColor, popover }
  })()`)
  expect(paint.list).toBe(paint.popover)
  const shown = () => inFrame<string[]>(f, `[...document.querySelectorAll('#aisle-list [data-slot="command-item"]')].filter(item => !item.hidden && item.offsetParent !== null).map(item => item.textContent.trim())`)
  expect(await shown()).toEqual(['Produce', 'Aisle 1 · Dairy', 'Aisle 2 · Bakery', 'Aisle 4 · Pasta & Grains'])
  // Typing narrows the suggestions; nothing matching says so.
  const type = (text: string) => inFrame(f, `(() => { const input = document.querySelector('#aisle-list [data-slot="command-input"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)}); input.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await type('dai')
  await expect.poll(shown).toEqual(['Aisle 1 · Dairy'])
  await type('zzz')
  await expect.poll(shown).toEqual([])
  expect(await inFrame<string>(f, 'document.getElementById("aisle-list").innerText')).toContain('No aisle')
  await type('bak')
  await expect.poll(shown).toEqual(['Aisle 2 · Bakery'])
  // Picking one fills the field and closes the list.
  await inFrame(f, `document.querySelector('#aisle-list [data-slot="command-item"]:not([hidden])').click()`)
  await expect.poll(() => inFrame<string>(f, 'document.getElementById("picked").textContent')).toBe('picked Aisle 2 · Bakery')
  await expect.poll(() => rect('#aisle-list')).toBeNull()
  // A menu opens under its button, and its item acts.
  await inFrame(f, `(() => { const button = document.getElementById('more'); button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' })) })()`)
  await expect.poll(() => rect('#more-list'), { timeout: 10_000 }).not.toBeNull()
  const more = (await rect('#more'))!
  await expect.poll(async () => (await rect('#more-list'))!.top, { timeout: 10_000 }).toBeGreaterThanOrEqual(more.bottom - 1)
  const menu = (await rect('#more-list'))!
  expect(menu.top - more.bottom).toBeLessThan(16)
  await inFrame(f, `document.querySelector('#more-list [role="menuitem"]').click()`)
  await expect.poll(() => inFrame<string>(f, 'document.getElementById("action").textContent')).toBe('action cleared')
  await expect(f.page.locator('[data-artifact-viewer]')).toHaveAttribute('data-artifact-status', 'ready')
})

test('T-I-016 a component that is not bundled still fails with "module not available"', async ({ boardFixture: f }) => {
  const { id } = await createArtifact(f, 'Drawer', 'import { Drawer } from "@/components/ui/drawer"\nexport default function A() { return <Drawer /> }\n')
  await runCate(f.page, f.terminal, 'artifact', 'open', id)
  const viewer = f.page.locator('[data-artifact-viewer]')
  await expect(viewer).toHaveAttribute('data-artifact-status', 'broken', { timeout: 20_000 })
  // An agent-opened node sits under its unfocused overlay: the user clicks the
  // node first, then Show error with the real pointer.
  const [panelId] = await viewerPanels(f.page)
  await focusPanel(f, panelId)
  await viewer.getByRole('button', { name: 'Show error' }).click()
  await expect(viewer).toContainText('module not available: @/components/ui/drawer')
})

test('T-I-017 in the real frame: a handler error leaves the artifact on screen; a later render error that blanks it reloads it once, then shows the broken state', async ({ boardFixture: f }) => {
  const { id } = await createArtifact(f, 'Breaks later', BREAKS_LATER)
  await openAndWait(f, id, 'Rows 2')
  const viewer = f.page.locator('[data-artifact-viewer]')
  await expect(viewer).toHaveAttribute('data-artifact-status', 'ready')
  await inFrame(f, 'document.getElementById("ok").click()')
  // A handler error that is (rightly) only recorded changes nothing on screen to wait for.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- gives a wrongly shown broken state time to appear; no signal for its absence
  await f.page.waitForTimeout(300)
  await expect(viewer).toHaveAttribute('data-artifact-status', 'ready')
  expect(await inFrame<string>(f, 'document.getElementById("artifact-root").innerText')).toContain('Rows 2')
  // The first time, the artifact is loaded again by itself: the same page, without the mark.
  await inFrame(f, 'window.firstLoad = true; document.getElementById("break").click()')
  // eslint-disable-next-line e2e/swallowed-failure -- while the frame reloads it can't be asked; the poll goes on until it answers
  await expect.poll(() => inFrame<string>(f, 'window.firstLoad ? "first load" : document.getElementById("artifact-root").innerText').catch(() => ''), { timeout: RELOADED_MS }).toContain('Rows 2')
  await expect(viewer).toHaveAttribute('data-artifact-status', 'ready')
  await inFrame(f, 'document.getElementById("break").click()')
  await expect(viewer).toHaveAttribute('data-artifact-status', 'broken', { timeout: 5_000 })
  await expect(viewer).toContainText("This artifact didn't load")
  await expect(viewer.getByRole('button', { name: 'Ask the agent to fix' })).toBeEnabled()
})

test('T-I-005 Markdown and Mermaid blocks render with theme colours', async ({ boardFixture: f }) => {
  const { id } = await createArtifact(f, 'Plan', DOCS)
  await openAndWait(f, id, 'Plan')
  expect(await inFrame<number>(f, 'document.querySelectorAll("h2").length')).toBe(1)
  await expect.poll(() => inFrame<number>(f, 'document.querySelectorAll("[data-mermaid] svg").length'), { timeout: 15_000 }).toBe(1)
  // The heading takes the theme's --foreground, and the diagram's boxes its --card (frame components/mermaid.tsx).
  const paint = await inFrame<{ heading: string; foreground: string; box: string; card: string }>(f, `(() => {
    const resolve = name => { const probe = document.createElement('i'); probe.style.color = 'var(' + name + ')'; document.body.append(probe); const value = getComputedStyle(probe).color; probe.remove(); return value }
    return { heading: getComputedStyle(document.querySelector('h2')).color, foreground: resolve('--foreground'),
      box: getComputedStyle(document.querySelector('[data-mermaid] svg .node rect, [data-mermaid] svg .node polygon')).fill, card: resolve('--card') }
  })()`)
  expect(paint.foreground).not.toBe('')
  expect(paint.heading).toBe(paint.foreground)
  expect(paint.box).toBe(paint.card)
})

test('T-I-006 an HTML artifact gets Tailwind and theme variables but no React components', async ({ boardFixture: f }) => {
  const { id } = await createArtifact(f, 'Plain', PLAIN, 'html')
  await openAndWait(f, id, 'n=1')
  expect(await inFrame<string>(f, 'document.getElementById("out").textContent')).toBe('n=1 react=undefined card=undefined')
  const primary = await inFrame<string>(f, 'getComputedStyle(document.documentElement).getPropertyValue("--primary").trim()')
  await expect.poll(() => inFrame<string>(f, 'getComputedStyle(document.querySelector("h2")).paddingTop')).toBe('16px')
  expect(primary).not.toBe('')
})

test('T-I-007 screenshot with no viewer open: 720 px PNG, no errors, an outline, no viewer opens', async ({ boardFixture: f }) => {
  const { id } = await createArtifact(f, 'Vendor comparison', VENDORS)
  const before = await viewerCount(f)
  const shot = await screenshot(f, id)
  expect(shot).toMatchObject({ width: 720, timedOut: false })
  expect(shot.errors).toEqual([])
  expect(shot.outline).toContain('Vendor comparison')
  expect(shot.outline).toMatch(/column: Vendor/)
  const png = readFileSync(shot.path)
  expect(png.subarray(1, 4).toString()).toBe('PNG')
  expect(png.readUInt32BE(16)).toBe(720)
  expect(await viewerCount(f)).toBe(before)
})

test('T-I-008 --width 420 --theme light renders 420 px wide in the light mapping', async ({ boardFixture: f }) => {
  const { id } = await createArtifact(f, 'Vendor comparison', VENDORS)
  const shot = await screenshot(f, id, '--width', '420', '--theme', 'light')
  expect(shot.width).toBe(420)
  expect(readFileSync(shot.path).readUInt32BE(16)).toBe(420)
  expect(shot.timedOut).toBe(false)
  // CoOperate Light's --background is white and CoOperate Dark's is #141d31: the
  // PNG's top-left corner (the page background, outside the p-4 grid) shows which mapping rendered it.
  const corner = (file: string) => f.app.evaluate(({ nativeImage }, png) => {
    const bitmap = nativeImage.createFromPath(png).toBitmap()
    return Math.round((bitmap[0] + bitmap[1] + bitmap[2]) / 3)
  }, file)
  expect(await corner(shot.path), 'light background').toBeGreaterThan(230)
  const dark = await screenshot(f, id, '--width', '420', '--theme', 'dark')
  expect(await corner(dark.path), 'dark background').toBeLessThan(80)
})

test('T-I-009 thrown errors and blocked requests are listed; a blank artifact is flagged', async ({ boardFixture: f }) => {
  const throws = await createArtifact(f, 'Throws', THROWS)
  const thrown = await screenshot(f, throws.id)
  expect(thrown.errors.map(error => error.message).join('\n')).toContain('Render exploded')
  const network = await createArtifact(f, 'Network', NETWORK)
  expect((await screenshot(f, network.id)).loadFailures.length).toBeGreaterThan(0)
  const blank = await createArtifact(f, 'Blank', BLANK)
  const shot = await screenshot(f, blank.id)
  expect(shot.outline).toBe('')
  expect(shot.blank).toBe(true)
})

test('T-I-010 screenshot renders the latest unready file and leaves an open viewer alone', async ({ boardFixture: f }) => {
  const { id, file } = await createArtifact(f, 'Versions', 'export default function A() { return <h1>Version A</h1> }')
  await openAndWait(f, id, 'Version A')
  writeFileSync(path.join(f.workspace, file), 'export default function B() { return <h1>Version B</h1> }')
  const shot = await screenshot(f, id)
  expect(shot.outline).toContain('Version B')
  // The open viewer must not change; nothing signals that it did not.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- gives a wrongly pushed version time to reach the viewer
  await f.page.waitForTimeout(500)
  expect(await inFrame<string>(f, 'document.getElementById("artifact-root").innerText')).toContain('Version A')
})
