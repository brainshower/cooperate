// Drag and drop in artifacts — dnd-kit in the artifact frame, dragging by pointer and by keyboard in a tab and on a zoomed canvas, a move sent to the agent as a small change, an export that still drags offline, and the cooperate-artifact skill's example — Phase 18, drag and drop (REQ-001, REQ-002, REQ-003, REQ-005, REQ-006)
// Test Plan: drag-and-drop §4.1, §4.2.1
// One app per test (board fixture, closed in afterEach so a failure keeps its evidence).
//
// Pointer input is Playwright's mouse on the app's own page, at the place the
// artifact is drawn, so the canvas zoom and the webview boundary are in the
// path as they are for a person. Keys go to the frame with sendInputEvent, the
// way every other spec types into a guest page. The two fixture artifacts
// render their current data as JSON in a hidden <output id="data">: a React
// artifact has no window.artifactData, and the app gains no test hook.
import { test, expect } from '@playwright/test'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { ARTIFACT_FRAME_PARTITION, type ArtifactSummary } from '../src/shared/artifacts'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { bringNodeIntoView } from './fixtures/electron-app'
import { runCate } from './fixtures/workspace-cli-terminal'
import { focusPanel, installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { answerNativeMenus, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import { createArtifact, inFrame, makeArtifact, script, viewer, viewerPanels, writeArtifact, type CreatedArtifact } from './fixtures/artifact'

// --- The fixture artifacts -----------------------------------------------------------

interface FreeFormData { things: Record<string, { x: number; y: number }> }
interface GroupsData { groups: Record<string, { title: string; order: number }>; things: Record<string, { text: string; group: string; order: number }> }

const FREE_FORM_DATA: FreeFormData = { things: { a: { x: 40, y: 40 }, b: { x: 260, y: 60 }, c: { x: 120, y: 240 } } }
const GROUPS_DATA: GroupsData = {
  groups: { g1: { title: 'Group 1', order: 1 }, g2: { title: 'Group 2', order: 2 }, g3: { title: 'Group 3', order: 3 } },
  things: {
    t1: { text: 'Thing 1', group: 'g1', order: 1 }, t2: { text: 'Thing 2', group: 'g1', order: 2 }, t3: { text: 'Thing 3', group: 'g1', order: 3 },
    t4: { text: 'Thing 4', group: 'g2', order: 1 }, t5: { text: 'Thing 5', group: 'g2', order: 2 },
  },
}

/** Where the data block goes in a fixture's source. */
const DATA_SLOT = '/*DATA*/'

/** Free-form: a scrollable area with three things placed by x and y. */
const FREE_FORM = `import { useState } from 'react'
import { DndContext, PointerSensor, useDraggable, useSensor, useSensors } from '@dnd-kit/core'
import { CSS } from '@dnd-kit/utilities'
import { useArtifactData } from 'artifact'
export const data = ${DATA_SLOT}
function Thing({ id, at }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id })
  return (
    <div ref={setNodeRef} data-thing={id} data-dragging={isDragging ? 'true' : undefined} {...listeners} {...attributes}
      className="absolute flex items-center justify-center rounded border bg-card text-card-foreground select-none"
      style={{ left: at.x, top: at.y, width: 96, height: 48, touchAction: 'none', transform: CSS.Translate.toString(transform) }}>Thing {id}</div>
  )
}
export default function Area() {
  const [state, setState] = useArtifactData()
  const [log, setLog] = useState([])
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const note = what => setLog(before => [...before, what])
  const drop = event => {
    note('end')
    const thing = state.things[event.active.id]
    setState({ ...state, things: { ...state.things, [event.active.id]: { ...thing, x: Math.round(thing.x + event.delta.x), y: Math.round(thing.y + event.delta.y) } } })
  }
  return (
    <div style={{ height: '100vh', overflow: 'auto' }}>
      <DndContext sensors={sensors} onDragStart={() => note('start')} onDragEnd={drop} onDragCancel={() => note('cancel')}>
        <div id="area" className="relative bg-muted" style={{ width: 1200, height: 900 }}>
          {Object.entries(state.things).map(([id, at]) => <Thing key={id} id={id} at={at} />)}
        </div>
      </DndContext>
      <output id="data" hidden>{JSON.stringify(state)}</output>
      <output id="log" hidden>{log.join(',')}</output>
    </div>
  )
}
`

/** Groups: two groups with things and one empty group; a thing is placed by
 *  its group and its order in it, written once, on drop. While a thing is held
 *  over another group it is shown there (dnd-kit's lists only move what is in
 *  them), from state the artifact keeps to itself until the drop. */
const GROUPS = `import { useState } from 'react'
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCorners, pointerWithin, useDroppable, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useArtifactData } from 'artifact'
export const data = ${DATA_SLOT}
const inGroup = (things, group, except) => Object.entries(things).filter(([id, thing]) => thing.group === group && id !== except).sort((a, b) => a[1].order - b[1].order)
/** The group and order a thing takes when dropped on another thing or on a group. */
function place(things, id, overId) {
  if (overId === id) return null
  const target = things[overId]
  const group = target ? target.group : overId
  const siblings = inGroup(things, group, id)
  let index = target ? siblings.findIndex(([sibling]) => sibling === overId) : siblings.length
  if (target && things[id].group === group && things[id].order < target.order) index += 1
  const before = siblings[index - 1] ? siblings[index - 1][1].order : undefined
  const after = siblings[index] ? siblings[index][1].order : undefined
  const order = before === undefined ? (after === undefined ? 1 : after - 1) : after === undefined ? before + 1 : (before + after) / 2
  return { group, order }
}
function Thing({ id, thing }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  return (
    <div ref={setNodeRef} data-thing={id} data-dragging={isDragging ? 'true' : undefined} {...attributes} {...listeners}
      className="flex items-center rounded border bg-card px-2 text-card-foreground select-none"
      style={{ height: 40, marginBottom: 8, touchAction: 'none', opacity: isDragging ? 0.4 : 1, transform: CSS.Transform.toString(transform), transition }}>{thing.text}</div>
  )
}
function Group({ id, group, things }) {
  const { setNodeRef } = useDroppable({ id })
  return (
    <div ref={setNodeRef} data-group={id} className="rounded border bg-muted" style={{ width: 180, minHeight: 320, padding: 8 }}>
      <div style={{ height: 24 }}>{group.title}</div>
      <SortableContext items={things.map(([thing]) => thing)} strategy={verticalListSortingStrategy}>
        {things.map(([thingId, thing]) => <Thing key={thingId} id={thingId} thing={thing} />)}
      </SortableContext>
    </div>
  )
}
const underPointer = args => { const hit = pointerWithin(args); return hit.length ? hit : closestCorners(args) }
export default function Groups() {
  const [state, setState] = useArtifactData()
  const [log, setLog] = useState([])
  const [over, setOver] = useState('')
  const [held, setHeld] = useState(null)
  const [preview, setPreview] = useState(null)
  // What is shown: the data, with the held thing where it would land.
  const shown = held && preview ? { ...state.things, [held]: { ...state.things[held], ...preview } } : state.things
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const note = what => setLog(before => [...before, what])
  const hover = event => {
    if (!event.over) return
    const next = place(shown, event.active.id, event.over.id)
    if (next && next.group !== shown[event.active.id].group) setPreview(next)
  }
  const drop = event => {
    note('end')
    setHeld(null)
    setPreview(null)
    setOver(event.over ? String(event.over.id) : 'nothing')
    const next = (event.over && place(shown, event.active.id, event.over.id)) || preview
    const before = state.things[event.active.id]
    if (next && (next.group !== before.group || next.order !== before.order)) setState({ ...state, things: { ...state.things, [event.active.id]: { ...before, ...next } } })
  }
  const groups = Object.entries(state.groups).sort((a, b) => a[1].order - b[1].order)
  return (
    <div style={{ height: '100vh', overflow: 'auto' }}>
      <DndContext sensors={sensors} collisionDetection={underPointer} onDragStart={event => { note('start'); setHeld(event.active.id) }} onDragOver={hover} onDragEnd={drop} onDragCancel={() => { note('cancel'); setHeld(null); setPreview(null) }}>
        <div id="groups" style={{ display: 'flex', gap: 16, padding: 16 }}>
          {groups.map(([id, group]) => <Group key={id} id={id} group={group} things={inGroup(shown, id)} />)}
        </div>
        {/* What follows the pointer: a thing dragged over another group is not moved by its own list. */}
        <DragOverlay dropAnimation={null}>
          {held ? <div id="held" className="flex items-center rounded border bg-card px-2 text-card-foreground shadow" style={{ height: 40 }}>{state.things[held].text}</div> : null}
        </DragOverlay>
      </DndContext>
      <output id="data" hidden>{JSON.stringify(state)}</output>
      <output id="log" hidden>{log.join(',')}</output>
      <output id="over" hidden>{over}</output>
    </div>
  )
}
`

const freeForm = (data: FreeFormData = FREE_FORM_DATA) => FREE_FORM.replace(DATA_SLOT, () => JSON.stringify(data))
const groups = (data: GroupsData = GROUPS_DATA) => GROUPS.replace(DATA_SLOT, () => JSON.stringify(data))

/** Every name of Requirements §6.1.1 criterion 2, each one used. */
const EVERY_NAME = `import { DndContext, useDraggable, useDroppable } from '@dnd-kit/core'
import { SortableContext, useSortable } from '@dnd-kit/sortable'
import { restrictToParentElement } from '@dnd-kit/modifiers'
import { CSS } from '@dnd-kit/utilities'
function Loose() {
  const { attributes, listeners, setNodeRef, transform } = useDraggable({ id: 'loose' })
  return <div ref={setNodeRef} id="loose" {...listeners} {...attributes} style={{ transform: CSS.Translate.toString(transform) }}>Loose</div>
}
function Row({ id }) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id })
  return <li ref={setNodeRef} data-row={id} {...attributes} {...listeners} style={{ transform: CSS.Transform.toString(transform), transition }}>Row {id}</li>
}
function Target() {
  const { setNodeRef, isOver } = useDroppable({ id: 'target' })
  return <div ref={setNodeRef} id="target">{isOver ? 'over' : 'idle'}</div>
}
export default function Every() {
  return (
    <DndContext modifiers={[restrictToParentElement]}>
      <div className="p-4">
        <h1 id="ok">Every name</h1>
        <Loose />
        <Target />
        <SortableContext items={['one', 'two']}><ul>{['one', 'two'].map(id => <Row key={id} id={id} />)}</ul></SortableContext>
      </div>
    </DndContext>
  )
}
`
const NO_DRAGGING = `import { Card, CardContent } from '@/components/ui/card'
export default function Plain() { return <Card className="m-4"><CardContent><p id="ok">No dragging here</p></CardContent></Card> }
`

/** The scripted agent. A prompt with SCRIPT:[…] makes those tool calls and says
 *  "done". A release brief for an artifact makes it do what the skill tells an
 *  agent to: read what was sent (artifact_changes), find the file, write every
 *  sent value into the data block, and show the new version. */
const RESPONDER = `(context) => {
  const SOURCES = ${JSON.stringify({ freeForm: FREE_FORM, groups: GROUPS })}
  const messages = context.messages
  let last = -1
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') { last = i; break }
  const textOf = content => typeof content === 'string' ? content : (content ?? []).map(part => part.text ?? '').join('')
  const text = textOf(messages[last]?.content)
  const results = messages.slice(last + 1).filter(message => message.role === 'toolResult')
  const done = results.length
  const call = (name, args) => fauxAssistantMessage([fauxToolCall(name, args, { id: 'call-' + last + '-' + done })])
  const scripted = text.match(/SCRIPT:(\\[[\\s\\S]*\\])/)
  if (scripted) {
    const calls = JSON.parse(scripted[1])
    return done < calls.length ? call(calls[done].name, calls[done].args) : fauxAssistantMessage('done')
  }
  const brief = text.match(/^<cate-release-brief kind="artifact" id="([^"]+)"\\/>/)
  if (!brief) return fauxAssistantMessage('I will fix it.')
  const id = brief[1]
  if (done === 0) return call('artifact_changes', { artifact: id })
  const sent = JSON.parse(textOf(results[0].content)).changes
  if (!sent) return fauxAssistantMessage('Nothing was sent.')
  const data = JSON.parse(JSON.stringify(sent.baseline))
  for (const operation of sent.delta) {
    const keys = operation.path.split('/').slice(1)
    let at = data
    for (const key of keys.slice(0, -1)) at = at[key]
    at[keys[keys.length - 1]] = operation.value
  }
  if (done === 1) return call('artifact_list', {})
  if (done === 2) {
    const file = JSON.parse(textOf(results[1].content)).artifacts.find(item => item.id === id).file
    const source = (data.groups ? SOURCES.groups : SOURCES.freeForm).split(${JSON.stringify(DATA_SLOT)}).join(JSON.stringify(data))
    return call('write', { path: file, content: source })
  }
  if (done === 3) return call('artifact_show', { artifact: id })
  return fauxAssistantMessage('Changes applied: ' + sent.delta.map(operation => operation.path).join(' '))
}`

// --- Helpers over the running app ------------------------------------------------------

interface Point { x: number; y: number }
interface ChangesFile { sentAt: string; note: string | null; baseline: unknown; delta: Array<{ op: string; path: string; value?: unknown }>; delivery?: string }
interface ThreadMessage { type: string; text?: string; streaming?: boolean }

let f: BoardFixture

const panelsOf = (page: Page, type: string) => page.evaluate(t => window.__cateE2E!.panelIdsOfType(t), type)
async function newViewer(before: string[]): Promise<string> {
  await expect.poll(() => viewerPanels(f.page), { timeout: 30_000 }).toHaveLength(before.length + 1)
  return (await viewerPanels(f.page)).find(id => !before.includes(id))!
}
const inside = <T>(panelId: string, code: string) => inFrame<T>(f.app, f.page, panelId, code)
/** The fixture's current data, as it renders it. */
const dataOf = <T>(panelId: string) => inside<string | null>(panelId, 'document.getElementById("data")?.textContent ?? null').then(text => (text ? JSON.parse(text) as T : null)).catch(() => null)
/** What dnd-kit told the fixture: start, end, cancel, in order. */
const logOf = (panelId: string) => inside<string>(panelId, 'document.getElementById("log").textContent').then(text => (text ? text.split(',') : []))
/** dnd-kit starts listening for the keys of a keyboard drag one timer tick after the thing
 *  is picked up; a person's next key comes later than that. */
const KEY_PAUSE_MS = 250
/** The pause after a keyboard pick-up, before the next key. */
// eslint-disable-next-line playwright/no-wait-for-timeout -- dnd-kit attaches its key listeners on a timer after the pick-up, with nothing on the page to show it; the pick-up itself is waited on first
const afterPickUp = () => f.page.waitForTimeout(KEY_PAUSE_MS)
/** Whether a thing is shown in a group: a held thing is shown in the group it would land in. */
const shownIn = (id: string, group: string) => `document.querySelector('[data-group="${group}"] [data-thing="${id}"]') !== null`
const dragging = (panelId: string) => inside<number>(panelId, 'document.querySelectorAll("[data-dragging]").length')

/** An artifact made from a terminal, opened, and showing its data. */
async function open(label: string, source: string, expectData = true): Promise<{ artifact: CreatedArtifact; panelId: string }> {
  const artifact = await createArtifact(f.page, f.terminal, label)
  writeArtifact(f.workspace, artifact, source)
  const before = await viewerPanels(f.page)
  await runCate(f.page, f.terminal, 'artifact', 'open', artifact.id)
  const panelId = await newViewer(before)
  if (expectData) await expect.poll(() => dataOf(panelId), { timeout: 30_000 }).not.toBeNull()
  return { artifact, panelId }
}

/** Where the frame is drawn on the app's page, and how many page pixels one of its own pixels takes. */
async function frameOnPage(panelId: string): Promise<{ x: number; y: number; width: number; height: number; scale: number }> {
  const box = await viewer(f.page, panelId).locator('webview').boundingBox()
  expect(box, 'the frame is on the page').not.toBeNull()
  const width = await inside<number>(panelId, 'window.innerWidth')
  return { ...box!, scale: box!.width / width }
}
/** Wait until the frame has stopped moving on the page (a layout that just changed: a tab shown, a canvas closed). */
async function frameSettled(panelId: string): Promise<void> {
  const box = () => viewer(f.page, panelId).locator('webview').boundingBox().then(now => JSON.stringify(now))
  let last = ''
  // eslint-disable-next-line playwright/no-wait-for-timeout -- "stopped moving" is the box staying the same over time; there is no event for it
  await expect.poll(async () => { const before = last; last = await box(); await f.page.waitForTimeout(150); return before === last && last === await box() }, { timeout: 15_000 }).toBe(true)
}
/** A point of the frame (in its own pixels) on the app's page. */
async function onPage(panelId: string, point: Point): Promise<Point> {
  const frame = await frameOnPage(panelId)
  return { x: frame.x + point.x * frame.scale, y: frame.y + point.y * frame.scale }
}
/** The centre of an element of the frame, in the frame's own pixels. */
const centreIn = (panelId: string, selector: string) => inside<Point>(panelId,
  `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
const centreOnPage = async (panelId: string, selector: string) => onPage(panelId, await centreIn(panelId, selector))
const thing = (id: string) => `[data-thing="${id}"]`

/** Press, move in steps through a midpoint, and (unless held) release: dnd-kit needs the moves in between. */
async function drag(from: Point, to: Point, release = true): Promise<void> {
  await test.step(release ? 'drag with the pointer' : 'drag with the pointer and hold', async () => {
    await f.page.mouse.move(from.x, from.y)
    await f.page.mouse.down()
    await f.page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 10 })
    await f.page.mouse.move(to.x, to.y, { steps: 10 })
    if (release) await f.page.mouse.up()
  }, { box: true })
}

/** The frame's webContents id. */
const guestOf = (panelId: string) => f.page.evaluate(id => (document.querySelector(`[data-artifact-viewer="${id}"] webview`) as unknown as { getWebContentsId(): number }).getWebContentsId(), panelId)
/** A key pressed in a guest page (no character: Space must not scroll or click). */
const key = (contents: number, keyCode: string) => f.app.evaluate(({ webContents }, { contents, keyCode }) => {
  const guest = webContents.fromId(contents)!
  guest.focus()
  guest.sendInputEvent({ type: 'keyDown', keyCode })
  guest.sendInputEvent({ type: 'keyUp', keyCode })
}, { contents, keyCode })

/** Things by group, in order: what the fixture's data says the user sees. */
function arranged(data: GroupsData): Record<string, string[]> {
  return Object.fromEntries(Object.keys(data.groups).map(group => [group,
    Object.entries(data.things).filter(([, item]) => item.group === group).sort((a, b) => a[1].order - b[1].order).map(([id]) => id)]))
}

// The agent side.
const messagesOf = (chatId: string) => f.page.evaluate(id => window.__cateE2E!.cateAgentChatMessages(id) as ThreadMessage[], chatId)
const repliesWith = async (chatId: string, start: string) => (await messagesOf(chatId)).filter(message => message.type === 'assistant' && !!message.text && !message.streaming && message.text.startsWith(start)).map(message => message.text!)
const waitForReplies = (chatId: string, start: string, count: number) => expect.poll(async () => (await repliesWith(chatId, start)).length, { timeout: 60_000 }).toBeGreaterThanOrEqual(count)
const strip = (viewerId: string) => viewer(f.page, viewerId).locator('[data-pending-strip="outgoing"]')
const readChanges = (folder: string): ChangesFile | null => { try { return JSON.parse(readFileSync(path.join(folder, 'changes.json'), 'utf8')) as ChangesFile } catch { return null } }
/** Changes the agent has received: written, and no longer marked as on their way. */
const sentChanges = (folder: string) => { const file = readChanges(folder); return file && !file.delivery ? file : null }

/** A chat whose agent makes an artifact from `source` and opens it; the viewer is focused, as after a click. */
async function chatWithArtifact(label: string, folder: string, source: string) {
  const before = await viewerPanels(f.page)
  const chat = await startPiPanel(f, { x: 60, y: 760 }, script([...makeArtifact(label, folder, source), { name: 'artifact_open', args: { artifact: folder } }]))
  const viewerId = await newViewer(before)
  await waitForReplies(chat.chatId, 'done', 1)
  let artifact: ArtifactSummary | undefined
  await expect.poll(async () => {
    const all = await f.page.evaluate(() => window.electronAPI.artifactList(window.__cateE2E!.selectedWorkspaceId()))
    return (artifact = all.find(item => item.label === label)) !== undefined
  }, { timeout: 30_000 }).toBe(true)
  await expect.poll(() => dataOf(viewerId), { timeout: 30_000 }).not.toBeNull()
  await focusPanel(f, viewerId)
  return { ...chat, viewerId, artifact: artifact!, folder: path.join(f.workspace, artifact!.folder) }
}
/** Release, then Send, and what the agent received. */
async function send(viewerId: string, folder: string): Promise<ChangesFile> {
  return test.step('Release, then Send', async () => {
    const outgoing = strip(viewerId)
    await expect(outgoing).toBeVisible({ timeout: 10_000 })
    await outgoing.getByRole('button', { name: 'Release', exact: true }).click()
    await outgoing.getByRole('button', { name: 'Send', exact: true }).click()
    await expect.poll(() => sentChanges(folder), { timeout: 30_000 }).not.toBeNull()
    return sentChanges(folder)!
  }, { box: true })
}

/** The built frame files that hold a dnd-kit package. */
function dndKitChunks(): string[] {
  const graph = JSON.parse(readFileSync(path.resolve('dist/artifact-frame/modules.json'), 'utf8')) as { files: Record<string, { source?: string }> }
  return Object.entries(graph.files).filter(([, file]) => /node_modules\/@dnd-kit\//.test(file.source ?? '')).map(([name]) => name)
}
/** Record every file the artifact frames are served from now on. (The frame's files come from its own
 *  scheme, which the page's resource timing does not list; the session's requests do.) */
const recordFrameLoads = () => f.app.evaluate(({ session }, partition) => {
  const state = globalThis as unknown as { __frameLoads?: Array<{ contents: number; url: string }> }
  if (state.__frameLoads) return
  const loads: Array<{ contents: number; url: string }> = state.__frameLoads = []
  session.fromPartition(partition).webRequest.onCompleted(details => { loads.push({ contents: details.webContentsId ?? -1, url: details.url }) })
}, ARTIFACT_FRAME_PARTITION)
/** The files one viewer's frame has loaded. */
async function loadedFiles(panelId: string): Promise<string[]> {
  const guest = await guestOf(panelId)
  return f.app.evaluate((_electron, guest) => (globalThis as unknown as { __frameLoads: Array<{ contents: number; url: string }> }).__frameLoads.filter(load => load.contents === guest).map(load => load.url), guest)
}

interface Screenshot { errors: Array<{ message: string }>; loadFailures: string[]; blank?: true; timedOut: boolean }
const screenshot = async (id: string) => JSON.parse(await runCate(f.page, f.terminal, 'artifact', 'screenshot', id, '--json')) as Screenshot

// =====================================================================================

test.beforeEach(async () => {
  f = await launchBoardFixture()
  await installFauxResponder(f, RESPONDER)
  await answerNativeMenus(f.app)
  await recordFrameLoads()
})

test.afterEach(async () => { await f?.close() })

test('T-I-001 an artifact importing every dnd-kit name renders, with no errors, no load failures and no blocked requests', async () => {
  const { artifact, panelId } = await open('Every name', EVERY_NAME, false)
  await expect.poll(() => inside<string>(panelId, 'document.getElementById("ok")?.textContent ?? ""'), { timeout: 30_000 }).toBe('Every name')
  await expect(viewer(f.page, panelId)).toHaveAttribute('data-artifact-status', 'ready')
  // Each hook ran (two Reacts would have thrown): the draggable, the droppable and both sortable rows are drawn.
  expect(await inside<string[]>(panelId, '[document.getElementById("loose")?.getAttribute("role"), document.getElementById("target")?.textContent, String(document.querySelectorAll("[data-row]").length)]'))
    .toEqual(['button', 'idle', '2'])
  // Its libraries came from the frame's own bundle, and nothing was refused.
  const loaded = await loadedFiles(panelId)
  const chunks = dndKitChunks()
  expect(chunks.length).toBeGreaterThanOrEqual(4)
  for (const chunk of chunks) expect(loaded.some(name => name.endsWith(chunk)), chunk).toBe(true)
  for (const name of loaded) expect(name, 'a request outside the frame').not.toMatch(/^https?:/)
  const shot = await screenshot(artifact.id)
  expect(shot.errors).toEqual([])
  expect(shot.loadFailures).toEqual([])
  expect(shot.blank).toBeUndefined()
  expect(shot.timedOut).toBe(false)
})

test('T-I-002 an artifact with no dnd-kit import loads no dnd-kit chunk', async () => {
  const { panelId } = await open('No dragging', NO_DRAGGING, false)
  await expect.poll(() => inside<string>(panelId, 'document.getElementById("ok")?.textContent ?? ""'), { timeout: 30_000 }).toBe('No dragging here')
  const loaded = await loadedFiles(panelId)
  // The frame did load its files (the check can see them), and none is dnd-kit's.
  expect(loaded.some(name => /chunks\/.+\.js$/.test(name))).toBe(true)
  for (const chunk of dndKitChunks()) expect(loaded.some(name => name.endsWith(chunk)), chunk).toBe(false)
})

for (const name of ['@dnd-kit/react', '@dnd-kit/accessibility', 'react-dnd']) test(`T-I-003 an artifact importing ${name}, a drag library that is not bundled, shows "module not available" with its name`, async () => {
  const { panelId } = await open(`Not bundled ${name}`, `import * as library from '${name}'\nexport default function A() { return <p>{Object.keys(library).length}</p> }\n`, false)
  await expect(viewer(f.page, panelId)).toHaveAttribute('data-artifact-status', 'broken', { timeout: 15_000 })
  // Opened from a terminal, the viewer is not focused: a person clicks it first, then Show error.
  await focusPanel(f, panelId)
  await viewer(f.page, panelId).getByRole('button', { name: 'Show error' }).click()
  await expect(viewer(f.page, panelId)).toContainText(`module not available: ${name}`)
})

test('T-I-006 on a canvas at zoom 1.36, focused: a drag of D screen pixels moves the thing by D ÷ 1.36, and it ends under the pointer', async () => {
  const { panelId } = await open('Free-form zoomed', freeForm())
  await f.page.evaluate(() => window.__cateE2E!.setZoom(1.36))
  await focusPanel(f, panelId, { x: 330, y: 70 })
  const frame = await frameOnPage(panelId)
  expect(frame.scale).toBeCloseTo(1.36, 2)
  const from = await centreOnPage(panelId, thing('a'))
  const to = { x: from.x + 136, y: from.y + 68 }
  await drag(from, to)
  await expect.poll(() => logOf(panelId)).toEqual(['start', 'end'])
  const after = (await dataOf<FreeFormData>(panelId))!
  // 136 and 68 screen pixels are 100 and 50 of the artifact's own.
  expect(Math.abs(after.things.a.x - (FREE_FORM_DATA.things.a.x + 136 / 1.36))).toBeLessThanOrEqual(2)
  expect(Math.abs(after.things.a.y - (FREE_FORM_DATA.things.a.y + 68 / 1.36))).toBeLessThanOrEqual(2)
  expect(after.things.b).toEqual(FREE_FORM_DATA.things.b)
  expect(after.things.c).toEqual(FREE_FORM_DATA.things.c)
  // It was pressed at its centre, so its centre is where the pointer let go.
  const landed = await centreOnPage(panelId, thing('a'))
  expect(Math.abs(landed.x - to.x)).toBeLessThanOrEqual(4)
  expect(Math.abs(landed.y - to.y)).toBeLessThanOrEqual(4)
  expect(await dragging(panelId)).toBe(0)
})

test('T-I-007 on a canvas, not focused: a press that moves past the drag distance moves the node, not the thing; a press that barely moves focuses the panel and no drag starts', async () => {
  const { panelId } = await open('Free-form unfocused', freeForm())
  const nodeId = (await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))!
  await bringNodeIntoView(f.page, nodeId, { x: 360, y: 140 })
  const overlay = f.page.locator(`[data-node-id="${nodeId}"] [data-unfocused-overlay]`)
  const overlayTakesPresses = () => overlay.evaluate(element => getComputedStyle(element).pointerEvents !== 'none')
  const origin = () => f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.origin, nodeId)
  // Opened by an agent, it does not take focus: the overlay is in front of the artifact.
  expect(await overlayTakesPresses()).toBe(true)
  expect(await f.page.evaluate(() => window.__cateE2E!.activePanelId())).not.toBe(panelId)

  await test.step('a press that moves 40 px on the unfocused node moves the node, not the thing', async () => {
    const zoom = await f.page.evaluate(() => window.__cateE2E!.zoom())
    const before = await origin()
    const at = await centreOnPage(panelId, thing('a'))
    await f.page.mouse.move(at.x, at.y)
    await f.page.mouse.down()
    await f.page.mouse.move(at.x + 20, at.y + 10, { steps: 10 })
    await f.page.mouse.move(at.x + 40, at.y + 20, { steps: 10 })
    await f.page.mouse.up()
    await expect.poll(async () => Math.abs((await origin()).x - before.x - 40 / zoom)).toBeLessThanOrEqual(2)
    const now = await origin()
    expect(Math.abs((now.x - before.x) - 40 / zoom)).toBeLessThanOrEqual(2)
    expect(Math.abs((now.y - before.y) - 20 / zoom)).toBeLessThanOrEqual(2)
    // The artifact saw no press: no drag, its data as it was, and the node is still not focused.
    expect(await logOf(panelId)).toEqual([])
    expect(await dragging(panelId)).toBe(0)
    expect(await dataOf<FreeFormData>(panelId)).toEqual(FREE_FORM_DATA)
    expect(await overlayTakesPresses()).toBe(true)
    expect(await f.page.evaluate(() => window.__cateE2E!.activePanelId())).not.toBe(panelId)
  })

  await test.step('a press that barely moves focuses the panel and no drag starts', async () => {
    const at = await centreOnPage(panelId, thing('a'))
    await f.page.mouse.move(at.x, at.y)
    await f.page.mouse.down()
    await f.page.mouse.move(at.x + 3, at.y + 2, { steps: 3 })
    await f.page.mouse.up()
    await expect.poll(overlayTakesPresses).toBe(false)
    expect(await f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(panelId)
    // eslint-disable-next-line playwright/no-wait-for-timeout -- a drag start the artifact should never see has no event to wait for; this gives a stray one time to arrive
    await f.page.waitForTimeout(300)
    expect(await logOf(panelId)).toEqual([])
    expect(await dragging(panelId)).toBe(0)
    expect(await dataOf<FreeFormData>(panelId)).toEqual(FREE_FORM_DATA)
  })

  await test.step('the next press is the artifact\'s: now it drags', async () => {
    const from = await centreOnPage(panelId, thing('a'))
    await drag(from, { x: from.x + 50, y: from.y + 30 })
    await expect.poll(async () => (await dataOf<FreeFormData>(panelId))?.things.a).toEqual({ x: 90, y: 70 })
  })
})

test('T-I-008 a drag released outside the artifact ends: nothing is being dragged, and a later pointer move does not move the thing', async () => {
  const { panelId } = await open('Free-form release outside', freeForm())
  await focusPanel(f, panelId)
  const frame = await frameOnPage(panelId)
  const from = await centreOnPage(panelId, thing('a'))
  // Past the artifact's left edge, over the app's own page.
  const outside = { x: frame.x - 60, y: from.y + 20 }
  await drag(from, outside)
  await expect.poll(async () => (await logOf(panelId)).at(-1), { timeout: 10_000 }).toMatch(/^(end|cancel)$/)
  expect((await logOf(panelId))[0]).toBe('start')
  expect(await dragging(panelId)).toBe(0)
  const settled = (await dataOf<FreeFormData>(panelId))!
  const place = () => inside<{ left: number; top: number }>(panelId, `(() => { const r = document.querySelector('${thing('a')}').getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top) } })()`)
  const before = await place()
  // The pointer comes back over the artifact with no button down.
  await f.page.mouse.move(frame.x + 300, frame.y + 300, { steps: 10 })
  await f.page.mouse.move(frame.x + 420, frame.y + 360, { steps: 10 })
  // eslint-disable-next-line playwright/no-wait-for-timeout -- a thing that does not follow the pointer has no event to wait for
  await f.page.waitForTimeout(300)
  expect(await place()).toEqual(before)
  expect(await dataOf<FreeFormData>(panelId)).toEqual(settled)
  expect(await dragging(panelId)).toBe(0)
  expect(await logOf(panelId)).toHaveLength(2)
  // The other things never moved.
  expect(settled.things.b).toEqual(FREE_FORM_DATA.things.b)
  expect(settled.things.c).toEqual(FREE_FORM_DATA.things.c)
})

test('T-I-009 by keyboard: Space, Right arrow, Space moves a thing to the next group; Escape instead leaves it where it was', async () => {
  const { panelId } = await open('Groups keyboard', groups())
  const guest = await guestOf(panelId)
  const focusThing = (id: string) => inside(panelId, `document.querySelector('${thing(id)}').focus()`)
  const pickedUp = () => inside<string | null>(panelId, 'document.querySelector("[data-dragging]")?.getAttribute("data-thing") ?? null')

  const moved = await test.step('Space, Right arrow, Space moves Thing 1 to Group 2', async () => {
    await focusThing('t1')
    await key(guest, 'Space')
    await expect.poll(pickedUp).toBe('t1')
    await afterPickUp()
    await key(guest, 'Right')
    await expect.poll(() => inside<boolean>(panelId, shownIn('t1', 'g2'))).toBe(true)
    await key(guest, 'Space')
    await expect.poll(async () => (await dataOf<GroupsData>(panelId))?.things.t1.group, { timeout: 10_000 }).toBe('g2')
    const data = (await dataOf<GroupsData>(panelId))!
    expect(arranged(data).g1).toEqual(['t2', 't3'])
    expect(arranged(data).g2).toContain('t1')
    expect(arranged(data).g3).toEqual([])
    for (const id of ['t2', 't3', 't4', 't5']) expect(data.things[id], id).toEqual(GROUPS_DATA.things[id])
    expect(await logOf(panelId)).toEqual(['start', 'end'])
    expect(await pickedUp()).toBeNull()
    // After a keyboard drop dnd-kit puts the focus back on the thing that was moved; the next key is pressed after that.
    await expect.poll(() => inside<string | null>(panelId, 'document.activeElement?.dataset?.thing ?? null')).toBe('t1')
    return data
  })

  await test.step('Escape during a keyboard drag leaves Thing 2 where it was', async () => {
    // The strip for the first change makes the frame shorter, and a resize ends a drag: wait for it.
    await expect(strip(panelId)).toBeVisible()
    await focusThing('t2')
    await key(guest, 'Space')
    await expect.poll(pickedUp).toBe('t2')
    await afterPickUp()
    await key(guest, 'Right')
    await expect.poll(() => inside<boolean>(panelId, shownIn('t2', 'g2'))).toBe(true)
    await key(guest, 'Escape')
    await expect.poll(async () => (await logOf(panelId)).at(-1)).toBe('cancel')
    expect(await pickedUp()).toBeNull()
    expect(await inside<boolean>(panelId, shownIn('t2', 'g1'))).toBe(true)
    expect(await dataOf<GroupsData>(panelId)).toEqual(moved)
  })
})

test('T-I-010 dragging a thing into an empty group puts it there with an order, and the other things are unchanged; a drag begun as the unsent-changes strip appears is not lost, and a drop in place changes nothing', async () => {
  const { panelId } = await open('Groups empty', groups())
  await focusPanel(f, panelId)

  await test.step('into the empty group', async () => {
    await drag(await centreOnPage(panelId, thing('t2')), await centreOnPage(panelId, '[data-group="g3"]'))
    await expect.poll(async () => (await dataOf<GroupsData>(panelId))?.things.t2.group, { timeout: 10_000 }).toBe('g3')
    const after = (await dataOf<GroupsData>(panelId))!
    expect(after.things.t2).toEqual({ text: 'Thing 2', group: 'g3', order: 1 })
    expect(arranged(after)).toEqual({ g1: ['t1', 't3'], g2: ['t4', 't5'], g3: ['t2'] })
    for (const id of ['t1', 't3', 't4', 't5']) expect(after.things[id], id).toEqual(GROUPS_DATA.things[id])
    expect(after.groups).toEqual(GROUPS_DATA.groups)
  })

  await test.step('a drag held while the strip appears', async () => {
    // The first change brings up the viewer's unsent-changes strip a moment later, which makes the
    // frame shorter. A drag begun before it appears is not lost to that resize: the next thing is
    // picked up at once and still held when the strip arrives.
    await expect(strip(panelId)).toHaveCount(0)
    const frameHeight = await inside<number>(panelId, 'window.innerHeight')
    await inside(panelId, 'window.__resizes = 0; window.addEventListener("resize", () => { window.__resizes++ })')
    // A second thing dropped on the first lands above it, between nothing and it.
    await drag(await centreOnPage(panelId, thing('t5')), await centreOnPage(panelId, thing('t2')), false)
    await expect(strip(panelId)).toBeVisible()
    await expect.poll(() => inside<number>(panelId, 'window.innerHeight')).toBeLessThan(frameHeight)
    expect(await dragging(panelId)).toBe(1)
    expect((await logOf(panelId)).at(-1)).toBe('start')
    // The artifact is told of the resize once the thing is let go.
    expect(await inside<number>(panelId, 'window.__resizes')).toBe(0)
    await f.page.mouse.up()
    await expect.poll(() => inside<number>(panelId, 'window.__resizes')).toBe(1)
    await expect.poll(async () => arranged((await dataOf<GroupsData>(panelId))!).g3, { timeout: 10_000 }).toEqual(['t5', 't2'])
    expect((await dataOf<GroupsData>(panelId))!.things.t5).toEqual({ text: 'Thing 5', group: 'g3', order: 0 })
  })

  await test.step('a drop in place', async () => {
    // Dropped where it already is, nothing changes.
    const settled = (await dataOf<GroupsData>(panelId))!
    const own = await centreOnPage(panelId, thing('t1'))
    await drag(own, { x: own.x + 12, y: own.y + 4 })
    await expect.poll(async () => (await logOf(panelId)).length).toBe(6)
    expect(await dataOf<GroupsData>(panelId)).toEqual(settled)
  })
})

test('T-I-011 a drag in the artifact starts no drag of the app\'s own, and the command palette still opens afterwards', async () => {
  const { panelId } = await open('Free-form app drags', freeForm())
  await focusPanel(f, panelId)
  const nodeId = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)
  const node = () => f.page.evaluate(id => { const found = window.__cateE2E!.nodes().find(item => item.id === id)!; return { origin: found.origin, size: found.size } }, nodeId)
  const location = () => f.page.evaluate(id => window.__cateE2E!.panelLocation(id), panelId)
  const [nodeBefore, locationBefore, panelsBefore] = [await node(), await location(), await f.page.evaluate(() => window.__cateE2E!.nodes().length)]
  // Every drag the app has (dock tabs, the board, a file dropped on a node) is a native drag on its page, or the drag store.
  await f.page.evaluate(() => {
    const seen: string[] = []
    ;(window as unknown as { __nativeDrags: string[] }).__nativeDrags = seen
    for (const type of ['dragstart', 'dragenter', 'dragover', 'drop']) window.addEventListener(type, () => { seen.push(type) }, true)
  })
  const nativeDrags = () => f.page.evaluate(() => (window as unknown as { __nativeDrags: string[] }).__nativeDrags)

  await test.step('a held drag starts no drag of the app\'s', async () => {
    const from = await centreOnPage(panelId, thing('b'))
    await drag(from, { x: from.x + 90, y: from.y + 110 }, false)
    // Held: the artifact is dragging, the app is not.
    await expect.poll(() => dragging(panelId)).toBe(1)
    expect(await f.page.evaluate(() => window.__cateE2E!.dragSnapshot())).toMatchObject({ isDragging: false, sourceKind: null, targetKind: null })
    expect(await node()).toEqual(nodeBefore)
    expect(await nativeDrags()).toEqual([])
  })

  await test.step('after the drop', async () => {
    await f.page.mouse.up()
    await expect.poll(async () => (await dataOf<FreeFormData>(panelId))?.things.b).toEqual({ x: FREE_FORM_DATA.things.b.x + 90, y: FREE_FORM_DATA.things.b.y + 110 })
    expect(await f.page.evaluate(() => window.__cateE2E!.dragSnapshot())).toMatchObject({ isDragging: false, sourceKind: null, targetKind: null })
    expect(await node()).toEqual(nodeBefore)
    expect(await location()).toEqual(locationBefore)
    expect(await f.page.evaluate(() => window.__cateE2E!.nodes().length)).toBe(panelsBefore)
    expect(await nativeDrags()).toEqual([])
    // No text was selected by the drag, in the artifact or in the app.
    expect(await inside<string>(panelId, 'String(getSelection())')).toBe('')
    expect(await f.page.evaluate(() => String(getSelection()))).toBe('')
  })

  await test.step('the command palette opens with the frame focused', async () => {
    // The palette shortcut is an application-menu accelerator, which macOS runs before any
    // page sees the key: the menu carries it, and its action reaches the window while the frame has focus.
    const accelerator = await f.app.evaluate(({ Menu }) => {
      const find = (items: Electron.MenuItem[]): string | undefined => {
        for (const item of items) { if (item.accelerator && /Find Command, Setting, or File/i.test(item.label)) return item.accelerator; const inner = item.submenu ? find(item.submenu.items) : undefined; if (inner) return inner }
        return undefined
      }
      return find(Menu.getApplicationMenu()?.items ?? []) ?? null
    })
    expect(accelerator).toMatch(/K$/i)
    const guest = await guestOf(panelId)
    await f.app.evaluate(({ webContents }, guest) => { webContents.fromId(guest)!.focus() }, guest)
    expect(await inside<boolean>(panelId, 'document.hasFocus()')).toBe(true)
    await f.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.send('menu:triggerAction', 'commandPalette') })
    await expect(f.page.locator('[data-onboarding="command-palette"]')).toBeVisible()
  })
})

test('T-I-012 in the real frame: the cooperate-artifact skill\'s draggable example moves a thing between groups by pointer and by keyboard, Escape leaves it, and nothing is written while it is held', async () => {
  const skill = readFileSync(path.resolve('resources/skills/cooperate-artifact/SKILL.md'), 'utf8')
  const section = skill.slice(skill.indexOf('\n## Dragging things'))
  const example = /```jsx\n([\s\S]*?)```/.exec(section)![1]
  const { panelId } = await open('Skill example', example, false)
  const arrangement = () => inside<Record<string, string[]>>(panelId,
    'Object.fromEntries([...document.querySelectorAll("section")].map(group => [group.querySelector("h2").textContent, [...group.querySelectorAll("li")].map(item => item.textContent)]))').catch(() => null)
  await expect.poll(arrangement, { timeout: 30_000 }).toEqual({ Now: ['Book the venue', 'Send the invitations'], Next: ['Order the catering'], Later: [] })
  // Wide enough for its three groups to sit side by side.
  const nodeId = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)
  await f.page.evaluate(id => window.__cateE2E!.resizeNode(id!, { width: 900, height: 640 }), nodeId)
  await focusPanel(f, panelId, { x: 330, y: 140 })
  await expect.poll(() => inside<number>(panelId, 'new Set([...document.querySelectorAll("section")].map(group => Math.round(group.getBoundingClientRect().top))).size')).toBe(1)
  const item = (text: string) => `(() => { const r = [...document.querySelectorAll('li')].find(item => item.textContent === ${JSON.stringify(text)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`
  const group = (title: string) => `(() => { const r = [...document.querySelectorAll('section')].find(group => group.querySelector('h2').textContent === ${JSON.stringify(title)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`
  const at = async (code: string) => onPage(panelId, await inside<Point>(panelId, code))
  const guest = await guestOf(panelId)
  const focusItem = (text: string) => inside(panelId, `[...document.querySelectorAll('li')].find(item => item.textContent === ${JSON.stringify(text)}).focus()`)
  const pressed = () => inside<string | null>(panelId, 'document.querySelector(\'li[aria-pressed="true"]\')?.textContent ?? null')

  await test.step('by pointer into the empty group', async () => {
    // Held over it, the thing is shown there and follows the pointer.
    await drag(await at(item('Send the invitations')), await at(group('Later')), false)
    await expect.poll(arrangement).toEqual({ Now: ['Book the venue'], Next: ['Order the catering'], Later: ['Send the invitations'] })
    // eslint-disable-next-line playwright/no-wait-for-timeout -- a write while held would reach the viewer only after the frame's 250 ms report interval, and nothing signals that no report was sent
    await f.page.waitForTimeout(600)
    await expect(strip(panelId)).toHaveCount(0)
    await f.page.mouse.up()
    // Written once, on drop: only now is there a change to send.
    await expect(strip(panelId)).toBeVisible()
    expect(await arrangement()).toEqual({ Now: ['Book the venue'], Next: ['Order the catering'], Later: ['Send the invitations'] })
  })

  await test.step('onto a thing in another group', async () => {
    // It lands above it. Held over it until it is shown where it would land, as a person sees, then let go.
    await drag(await at(item('Send the invitations')), await at(item('Order the catering')), false)
    await expect.poll(arrangement).toEqual({ Now: ['Book the venue'], Next: ['Send the invitations', 'Order the catering'], Later: [] })
    await f.page.mouse.up()
    await expect.poll(arrangement).toEqual({ Now: ['Book the venue'], Next: ['Send the invitations', 'Order the catering'], Later: [] })
  })

  const moved = await test.step('by keyboard', async () => {
    // Space, Right arrow, Space.
    await focusItem('Book the venue')
    await key(guest, 'Space')
    await expect.poll(pressed).toBe('Book the venue')
    await afterPickUp()
    await key(guest, 'Right')
    await expect.poll(async () => (await arrangement())?.Next).toContain('Book the venue')
    await key(guest, 'Space')
    await expect.poll(pressed).toBeNull()
    // After a keyboard drop dnd-kit puts the focus back on the thing that was moved; the next key is pressed after that.
    await expect.poll(() => inside<string | null>(panelId, 'document.activeElement?.textContent ?? null')).toBe('Book the venue')
    const now = (await arrangement())!
    expect(now.Now).toEqual([])
    expect([...now.Next].sort()).toEqual(['Book the venue', 'Order the catering', 'Send the invitations'])
    return now
  })

  await test.step('Escape', async () => {
    // Shown in the next group while held, back where it was when let go.
    await focusItem('Order the catering')
    await key(guest, 'Space')
    await expect.poll(pressed).toBe('Order the catering')
    await afterPickUp()
    await key(guest, 'Right')
    await expect.poll(async () => (await arrangement())?.Later).toEqual(['Order the catering'])
    await key(guest, 'Escape')
    await expect.poll(arrangement).toEqual(moved)
  })
})

test('T-E-001 a move between groups sends only that thing\'s group and order; the agent writes them back and the artifact opens as the user left it',
  { annotation: { type: 'covers', description: 'T-E-003' } },
  async () => {
  const { viewerId, folder, chatId, artifact } = await chatWithArtifact('Groups', 'groups', groups())
  await expect(strip(viewerId)).toHaveCount(0)

  await test.step('the move is sent', async () => {
    // Thing 2 onto Thing 5: it goes above it, between Thing 4 and Thing 5.
    await drag(await centreOnPage(viewerId, thing('t2')), await centreOnPage(viewerId, thing('t5')))
    await expect.poll(async () => arranged((await dataOf<GroupsData>(viewerId))!), { timeout: 10_000 }).toEqual({ g1: ['t1', 't3'], g2: ['t4', 't2', 't5'], g3: [] })
    const sent = await send(viewerId, folder)
    expect(sent.baseline).toEqual(GROUPS_DATA)
    expect(sent.delta).toEqual([
      { op: 'replace', path: '/things/t2/group', value: 'g2' },
      { op: 'replace', path: '/things/t2/order', value: 1.5 },
    ])
  })

  await test.step('the agent writes it back and the user views the update', async () => {
    // T-E-003: the agent writes every sent value into the data block and shows the new version.
    await waitForReplies(chatId, 'Changes applied', 1)
    expect((await repliesWith(chatId, 'Changes applied'))[0]).toBe('Changes applied: /things/t2/group /things/t2/order')
    const moved: GroupsData = { ...GROUPS_DATA, things: { ...GROUPS_DATA.things, t2: { ...GROUPS_DATA.things.t2, group: 'g2', order: 1.5 } } }
    expect(readFileSync(path.join(f.workspace, artifact.file), 'utf8')).toBe(groups(moved))
    await expect.poll(async () => (await f.page.evaluate(() => window.electronAPI.artifactList(window.__cateE2E!.selectedWorkspaceId()))).find(item => item.id === artifact.id)?.updatedAt, { timeout: 15_000 }).not.toBe(artifact.updatedAt)
    await viewer(f.page, viewerId).getByRole('button', { name: 'View update' }).click()
    await expect.poll(() => dataOf<GroupsData>(viewerId), { timeout: 15_000 }).toEqual(moved)
    await expect.poll(() => logOf(viewerId).catch(() => null)).toEqual([])
    // The new version is the baseline: nothing is left to send.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- a strip that came back would follow a change report from the new version (250 ms interval); nothing signals that none came
    await f.page.waitForTimeout(1200)
    await expect(strip(viewerId)).toHaveCount(0)
    // What the user sees is the order they left: Thing 2 between Thing 4 and Thing 5.
    expect(await inside<string[]>(viewerId, '[...document.querySelectorAll(\'[data-group="g2"] [data-thing]\')].map(element => element.dataset.thing)')).toEqual(['t4', 't2', 't5'])
  })

  await test.step('a second move sends only itself', async () => {
    await focusPanel(f, viewerId)
    await drag(await centreOnPage(viewerId, thing('t1')), await centreOnPage(viewerId, '[data-group="g3"]'))
    await expect.poll(async () => (await dataOf<GroupsData>(viewerId))?.things.t1.group, { timeout: 10_000 }).toBe('g3')
    rmSync(path.join(folder, 'changes.json'), { force: true })
    const second = await send(viewerId, folder)
    expect(second.delta).toEqual([{ op: 'replace', path: '/things/t1/group', value: 'g3' }])
    await waitForReplies(chatId, 'Changes applied', 2)
  })
})

test('T-E-002 a free-form move sends only that thing\'s x and y; the agent writes them back and the artifact opens as the user left it',
  { annotation: { type: 'covers', description: 'T-E-009' } },
  async () => {
  const { viewerId, folder, chatId, artifact } = await chatWithArtifact('Free-form', 'free-form', freeForm())

  await test.step('the move is sent', async () => {
    const from = await centreOnPage(viewerId, thing('c'))
    await drag(from, { x: from.x + 150, y: from.y - 60 })
    await expect.poll(async () => (await dataOf<FreeFormData>(viewerId))?.things.c, { timeout: 10_000 }).toEqual({ x: 270, y: 180 })
    const sent = await send(viewerId, folder)
    expect(sent.baseline).toEqual(FREE_FORM_DATA)
    expect(sent.delta).toEqual([
      { op: 'replace', path: '/things/c/x', value: 270 },
      { op: 'replace', path: '/things/c/y', value: 180 },
    ])
  })

  await test.step('the agent writes it back and the user views the update', async () => {
    // T-E-009: the agent writes every sent value into the data block, and the thing is at the x and y the user left.
    await waitForReplies(chatId, 'Changes applied', 1)
    const moved: FreeFormData = { things: { ...FREE_FORM_DATA.things, c: { x: 270, y: 180 } } }
    expect(readFileSync(path.join(f.workspace, artifact.file), 'utf8')).toBe(freeForm(moved))
    await expect.poll(async () => (await f.page.evaluate(() => window.electronAPI.artifactList(window.__cateE2E!.selectedWorkspaceId()))).find(item => item.id === artifact.id)?.updatedAt, { timeout: 15_000 }).not.toBe(artifact.updatedAt)
    await viewer(f.page, viewerId).getByRole('button', { name: 'View update' }).click()
    await expect.poll(() => dataOf<FreeFormData>(viewerId), { timeout: 15_000 }).toEqual(moved)
    await expect.poll(() => logOf(viewerId).catch(() => null), { timeout: 15_000 }).toEqual([])
    expect(await inside<{ left: string; top: string }>(viewerId, `(() => { const style = document.querySelector('${thing('c')}').style; return { left: style.left, top: style.top } })()`)).toEqual({ left: '270px', top: '180px' })
    // eslint-disable-next-line playwright/no-wait-for-timeout -- as in T-E-001: a strip that came back would follow a change report; nothing signals that none came
    await f.page.waitForTimeout(1200)
    await expect(strip(viewerId)).toHaveCount(0)
  })

  await test.step('a second move sends only itself', async () => {
    // A move along one axis sends one value.
    await focusPanel(f, viewerId)
    const again = await centreOnPage(viewerId, thing('a'))
    await drag(again, { x: again.x + 80, y: again.y })
    await expect.poll(async () => (await dataOf<FreeFormData>(viewerId))?.things.a, { timeout: 10_000 }).toEqual({ x: 120, y: 40 })
    rmSync(path.join(folder, 'changes.json'), { force: true })
    expect((await send(viewerId, folder)).delta).toEqual([{ op: 'replace', path: '/things/a/x', value: 120 }])
    await waitForReplies(chatId, 'Changes applied', 2)
  })
})

test('T-E-007 Export HTML of the Groups artifact renders its groups and things with the network off, and a keyboard move works in the exported file', async () => {
  const { panelId } = await open('Groups export', groups())
  // The export goes to the test's own output folder, which Playwright clears.
  const outPath = test.info().outputPath('exported.html')

  await test.step('export', async () => {
    await f.app.evaluate(({ dialog }, out) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: out })) as unknown as typeof dialog.showSaveDialog
    }, outPath)
    const shown = (await menusShown(f.app)).length
    await pickNextMenuItem(f.app, 'export-html')
    // Opened from a terminal, the viewer is not focused: a person clicks it first, then ⋯.
    await focusPanel(f, panelId)
    await f.page.locator(`[data-panel-more="${panelId}"]`).click()
    // Wait on the file first: the export's first run loads its module into main, and an
    // evaluate in main while that happens can fail with "execution context destroyed" (E2E-193).
    await expect.poll(() => existsSync(outPath), { timeout: 20_000 }).toBe(true)
    expect((await menusShown(f.app)), 'the ⋯ menu was shown once').toHaveLength(shown + 1)
    const html = readFileSync(outPath, 'utf8')
    expect(html).not.toMatch(/<script[^>]*\ssrc=/)
    expect(html).toContain('useSortable')
  })

  const offline = await test.step('open offline', async () => {
    // A fresh page with the network off: every request that is not the file itself is cancelled and recorded.
    // The window goes with the app at the end of the test.
    return f.app.evaluate(async ({ BrowserWindow, session }, file) => {
      const state = globalThis as unknown as { __dragExportRequests: string[]; __dragExportConsole: string[] }
      state.__dragExportRequests = []
      state.__dragExportConsole = []
      const fresh = session.fromPartition(`artifact-drag-export-${Date.now()}`)
      fresh.webRequest.onBeforeRequest((details, callback) => {
        const local = /^(file|blob|data|devtools):/.test(details.url)
        if (!local) state.__dragExportRequests.push(details.url)
        callback({ cancel: !local })
      })
      const window = new BrowserWindow({
        show: false, width: 720, height: 600, useContentSize: true, frame: false, paintWhenInitiallyHidden: true,
        webPreferences: { session: fresh, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
      })
      window.webContents.on('console-message', (_event, level, message) => { if (level >= 3) state.__dragExportConsole.push(String(message)) })
      await window.loadFile(file)
      return window.webContents.id
    }, outPath)
  })

  const inExport = <T>(code: string) => f.app.evaluate(({ webContents }, { id, code }) => webContents.fromId(id)!.executeJavaScript(code), { id: offline, code }) as Promise<T>
  const exported = () => inExport<string | null>('document.getElementById("data")?.textContent ?? null').then(text => (text ? JSON.parse(text) as GroupsData : null)).catch(() => null)

  await test.step('the export renders its groups and things', async () => {
    await expect.poll(exported, { timeout: 30_000, message: 'the exported page rendered' }).toEqual(GROUPS_DATA)
    expect(await inExport<string[]>('[...document.querySelectorAll("[data-group]")].map(element => element.dataset.group)')).toEqual(['g1', 'g2', 'g3'])
    expect(await inExport<string[]>('[...document.querySelectorAll("[data-thing]")].map(element => element.textContent)')).toEqual(['Thing 1', 'Thing 2', 'Thing 3', 'Thing 4', 'Thing 5'])
  })

  await test.step('keyboard move in the export', async () => {
    // The same keyboard move as in the viewer.
    await inExport(`document.querySelector('${thing('t1')}').focus()`)
    await key(offline, 'Space')
    await expect.poll(() => inExport<string | null>('document.querySelector("[data-dragging]")?.getAttribute("data-thing") ?? null')).toBe('t1')
    await afterPickUp()
    await key(offline, 'Right')
    await expect.poll(() => inExport<boolean>(shownIn('t1', 'g2'))).toBe(true)
    await key(offline, 'Space')
    await expect.poll(async () => (await exported())?.things.t1.group, { timeout: 10_000 }).toBe('g2')
    expect(arranged((await exported())!).g1).toEqual(['t2', 't3'])
    // It asked the network for nothing, and nothing failed.
    expect(await f.app.evaluate(() => (globalThis as unknown as { __dragExportRequests: string[] }).__dragExportRequests)).toEqual([])
    expect(await f.app.evaluate(() => (globalThis as unknown as { __dragExportConsole: string[] }).__dragExportConsole)).toEqual([])
  })
})

test.describe('with no canvas', () => {
  test('T-I-005 in a window of tabs only: dragging a thing by (120, 80) changes its stored x and y by (120, 80); a press that barely moves is no drag, and a thing in another tab drags into an empty group', async () => {
    const { panelId } = await open('Free-form tab', freeForm())
    const tabbed = await open('Groups tab', groups())

    await test.step('tabs only', async () => {
      await f.app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
      // The artifacts were opened first (the terminal that makes them lives on the canvas), then
      // become tabs, so closing the canvas leaves the window tabs-only.
      for (const id of [panelId, tabbed.panelId]) await f.page.evaluate(panel => window.__cateE2E!.movePanelToZone(panel, 'center'), id)
      for (const canvas of await panelsOf(f.page, 'canvas')) await f.page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
      await expect.poll(() => panelsOf(f.page, 'canvas')).toEqual([])
      for (const id of [panelId, tabbed.panelId]) expect((await f.page.evaluate(panel => window.__cateE2E!.panelLocation(panel), id))?.kind).toBe('dock')
    })

    await test.step('free-form drag', async () => {
      await f.page.locator(`[data-tab-panel-id="${panelId}"]`).click()
      await expect(viewer(f.page, panelId).locator('webview')).toBeVisible()
      await expect.poll(() => dataOf(panelId), { timeout: 30_000 }).not.toBeNull()
      await frameSettled(panelId)
      const frame = await frameOnPage(panelId)
      expect(frame.scale).toBeCloseTo(1, 2)
      const from = await centreOnPage(panelId, thing('a'))
      const to = { x: from.x + 120, y: from.y + 80 }
      await drag(from, to)
      await expect.poll(() => logOf(panelId)).toEqual(['start', 'end'])
      const after = (await dataOf<FreeFormData>(panelId))!
      expect(Math.abs(after.things.a.x - (FREE_FORM_DATA.things.a.x + 120))).toBeLessThanOrEqual(2)
      expect(Math.abs(after.things.a.y - (FREE_FORM_DATA.things.a.y + 80))).toBeLessThanOrEqual(2)
      expect(after.things.b).toEqual(FREE_FORM_DATA.things.b)
      expect(after.things.c).toEqual(FREE_FORM_DATA.things.c)
      const landed = await centreOnPage(panelId, thing('a'))
      expect(Math.abs(landed.x - to.x)).toBeLessThanOrEqual(4)
      expect(Math.abs(landed.y - to.y)).toBeLessThanOrEqual(4)
    })

    await test.step('a press that barely moves', async () => {
      // A press that moves less than the activation distance is a click, not a drag.
      const still = await centreOnPage(panelId, thing('b'))
      await f.page.mouse.move(still.x, still.y)
      await f.page.mouse.down()
      await f.page.mouse.move(still.x + 2, still.y + 1, { steps: 3 })
      await f.page.mouse.up()
      // eslint-disable-next-line playwright/no-wait-for-timeout -- a drag that should not start has no event to wait for
      await f.page.waitForTimeout(300)
      expect(await logOf(panelId)).toEqual(['start', 'end'])
      expect((await dataOf<FreeFormData>(panelId))!.things.b).toEqual(FREE_FORM_DATA.things.b)
    })

    await test.step('groups in a tab', async () => {
      // Between groups, and into the empty one, in a tab too.
      await f.page.locator(`[data-tab-panel-id="${tabbed.panelId}"]`).click()
      await expect(viewer(f.page, tabbed.panelId).locator('webview')).toBeVisible()
      await expect.poll(() => dataOf(tabbed.panelId), { timeout: 30_000 }).not.toBeNull()
      await frameSettled(tabbed.panelId)
      await drag(await centreOnPage(tabbed.panelId, thing('t1')), await centreOnPage(tabbed.panelId, '[data-group="g3"]'))
      await expect.poll(async () => arranged((await dataOf<GroupsData>(tabbed.panelId))!), { timeout: 10_000 }).toEqual({ g1: ['t2', 't3'], g2: ['t4', 't5'], g3: ['t1'] })
    })
  })
})
