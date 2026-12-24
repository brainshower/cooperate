// Helpers for the artifact specs: reach into a viewer's frame (a webview in
// its own session) from the main process, and drive `cooperate artifact` from a
// terminal.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runCate } from './workspace-cli-terminal'
import { focusPanel } from './faux-pi'

export interface CreatedArtifact { id: string; label: string; folder: string; file: string }

export async function createArtifact(page: Page, terminal: string, label: string, ...extra: string[]): Promise<CreatedArtifact> {
  const out = await runCate(page, terminal, 'artifact', 'create', label, ...extra, '--json')
  return JSON.parse(out.slice(out.indexOf('{'))) as CreatedArtifact
}

export function writeArtifact(workspace: string, artifact: CreatedArtifact, text: string): void {
  writeFileSync(path.join(workspace, artifact.file), text)
}
export function readArtifact(workspace: string, artifact: CreatedArtifact): string {
  return readFileSync(path.join(workspace, artifact.file), 'utf8')
}

/** Panel ids of every artifact viewer in the main window. */
export function viewerPanels(page: Page): Promise<string[]> {
  return page.evaluate(() => window.__cateE2E!.panelIdsOfType('artifact'))
}

/** Run a script inside the viewer's frame (the guest page). */
export async function inFrame<T>(app: ElectronApplication, page: Page, panelId: string, script: string): Promise<T> {
  const id = await page.evaluate(panel => {
    const viewer = document.querySelector<HTMLElement>(`[data-artifact-viewer="${panel}"]`)
    const webview = viewer?.querySelector('webview') as (HTMLElement & { getWebContentsId(): number }) | null
    try { return webview?.getWebContentsId() ?? null } catch { return null }
  }, panelId)
  expect(id, 'the viewer has a frame').not.toBeNull()
  return app.evaluate(async ({ webContents }, { id, script }) => webContents.fromId(id!)!.executeJavaScript(script), { id, script }) as Promise<T>
}

/** The text the viewer's frame currently shows. */
export function frameText(app: ElectronApplication, page: Page, panelId: string): Promise<string> {
  return inFrame<string>(app, page, panelId, 'document.body.innerText')
}

export function viewer(page: Page, panelId: string) {
  return page.locator(`[data-artifact-viewer="${panelId}"]`)
}

/**
 * The user presses an element of an artifact on the canvas: the viewer's node is
 * focused, then the real pointer clicks the element's centre, mapped from the
 * frame's coordinates to the app's page. (A script click in the frame, through
 * inFrame, is arrange only.)
 */
export async function pressInViewer(f: Parameters<typeof focusPanel>[0], panelId: string, selector: string): Promise<void> {
  await test.step(`press ${selector} in the artifact`, async () => {
    await focusPanel(f, panelId)
    const box = await viewer(f.page, panelId).locator('webview').boundingBox()
    expect(box, 'the viewer\'s frame is on the page').not.toBeNull()
    const at = await inFrame<{ x: number; y: number; width: number }>(f.app, f.page, panelId,
      `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: window.innerWidth } })()`)
    const scale = box!.width / at.width
    await f.page.mouse.click(box!.x + at.x * scale, box!.y + at.y * scale)
  }, { box: true })
}

export async function nodeOf(page: Page, panelId: string) {
  return page.evaluate(id => {
    const nodeId = window.__cateE2E!.nodeForPanel(id)
    return window.__cateE2E!.nodes().find(node => node.id === nodeId) ?? null
  }, panelId)
}

export const sample = {
  vendors: (title = 'Vendor comparison') => `import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
export default function Vendors() {
  return <Card className="m-4"><CardHeader><CardTitle>${title}</CardTitle></CardHeader><CardContent><p>Northwind, Contoso, Fabrikam</p></CardContent></Card>
}
`,
  version: (name: string) => `export default function Version() { return <h1>${name}</h1> }\n`,
  responsive: `export default function Responsive() {
  return <div id="grid" className="grid grid-cols-1 md:grid-cols-3 gap-2 p-2">{[1, 2, 3].map(n => <div key={n} className="h-10 bg-muted">{n}</div>)}</div>
}
`,
  broken: 'export default function Broken() { return <div>\n',
  link: `export default function Linky() { return <a id="link" href="https://example.com/">Example</a> }\n`,
  /** `themed`, with a data block the user can change (one checkbox). */
  themedChecklist: `import { useArtifactData } from 'artifact'
export const data = { agreed: false }
export default function Themed() {
  const [state, setState] = useArtifactData()
  return <div id="probe" className="bg-background text-foreground p-4">Themed <input type="checkbox" id="agreed" checked={state.agreed} onChange={() => setState({ agreed: !state.agreed })} /></div>
}
`,
}

/** The scripted agent (see fixtures/faux-pi.ts): it makes the tool calls a
 *  prompt carries in `SCRIPT:[…]`, in order, then says "done". Any other
 *  prompt (Ask the agent to fix) gets a plain reply. */
export const SCRIPTED_AGENT = `(context) => {
  const messages = context.messages
  let last = -1
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') { last = i; break }
  const content = messages[last]?.content
  const text = typeof content === 'string' ? content : (content ?? []).map(part => part.text ?? '').join('')
  const match = text.match(/SCRIPT:(\\[[\\s\\S]*\\])/)
  if (!match) return fauxAssistantMessage('I will fix it.')
  const calls = JSON.parse(match[1])
  const done = messages.slice(last + 1).filter(message => message.role === 'toolResult').length
  if (done < calls.length) return fauxAssistantMessage([fauxToolCall(calls[done].name, calls[done].args, { id: 'call-' + last + '-' + done })])
  return fauxAssistantMessage('done')
}`

export type ScriptedCall = { name: string; args: Record<string, unknown> }
export const script = (calls: ScriptedCall[]) => `SCRIPT:${JSON.stringify(calls)}`
/** The calls that make an artifact and write its file. */
export const makeArtifact = (label: string, folder: string, body: string): ScriptedCall[] => [
  { name: 'artifact_create', args: { label, folder } },
  { name: 'write', args: { path: `.cooperate/artifacts/${folder}/artifact.jsx`, content: body } },
]

/** Hold an artifact's link cards in a chat in the writing state, as they are
 *  while the agent's `artifact_open` / `artifact_show` call is still running.
 *  Both calls mark the version ready as they return, so with the scripted agent
 *  that state lasts a few milliseconds; this puts the chat's finished calls for
 *  the artifact back to "running" so the card's spinner can be looked at and
 *  measured (Build Spec C-10, B.5). Returns how many cards were held, and
 *  `release`, which puts the chat back exactly as it was. Nothing outside the
 *  chat's loaded thread changes: the artifact stays ready and nothing is saved. */
export async function holdCardsWriting(page: Page, chatId: string, artifactId: string): Promise<{ held: number; release(): Promise<void> }> {
  const held = await page.evaluate(({ chatId, artifactId }) => {
    const e2e = window.__cateE2E!
    const before = e2e.cateAgentChatMessages(chatId)
    const names = new Set(['artifact_open', 'artifact_show'])
    let count = 0
    const during = before.map(message => {
      if (message.type !== 'tool' || !names.has(message.name) || message.status !== 'success' || !String(message.result ?? '').includes(artifactId)) return message
      count++
      return { ...message, status: 'running' as const }
    })
    ;(window as unknown as { __heldCards?: Record<string, unknown> }).__heldCards = { ...(window as unknown as { __heldCards?: Record<string, unknown> }).__heldCards, [chatId]: before }
    e2e.setCateAgentChatMessages(chatId, during)
    return count
  }, { chatId, artifactId })
  return {
    held,
    release: () => page.evaluate(id => {
      const store = (window as unknown as { __heldCards?: Record<string, unknown> }).__heldCards ?? {}
      if (store[id]) window.__cateE2E!.setCateAgentChatMessages(id, store[id] as never)
      delete store[id]
    }, chatId),
  }
}

