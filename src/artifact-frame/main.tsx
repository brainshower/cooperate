// The artifact frame's runtime (Requirements REQ-002–REQ-004, REQ-006, §7.4).
// It receives `theme` and `source` from its viewer through the pinned
// preload's narrow channel, renders the artifact, and reports `ready`,
// `error`, `data` and `link`. Nothing else crosses.
import React, { Component, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ArtifactFrameErrorKind, ArtifactFrameTheme, FrameToViewer, ViewerToFrame } from '../shared/artifacts'
import { ARTIFACT_REQUIRE, compileArtifact } from './compile'
import { loadModules, makeRequire } from './modules'
import { keepNoChildFrames, removeWebRTC } from './webrtc'
import { holdResizeWhilePressed, trackHeldPointer } from '../shared/heldPointer'
import { measurePanelFit } from '../shared/panelOverflow'
import { checkDataBlock, createDataStore, htmlDataApi, readHtmlDataBlock, setActiveDataStore, type DataStore } from './runtime'

interface ArtifactHost {
  send(message: FrameToViewer): void
  onMessage(handler: (message: ViewerToFrame) => void): void
}
declare global {
  interface Window { artifactHost?: ArtifactHost; artifactData?: ReturnType<typeof htmlDataApi> }
}

const host: ArtifactHost = window.artifactHost ?? { send: () => {}, onMessage: () => {} }
const send = (message: FrameToViewer) => { try { host.send(message) } catch { /* viewer gone */ } }

// --- Sandbox behaviour (REQ-002) ------------------------------------------------

removeWebRTC(window)
keepNoChildFrames(window)

window.open = () => null
window.alert = () => {}
window.confirm = () => false
window.prompt = () => null

document.addEventListener('click', event => {
  const target = event.target as Element | null
  const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null
  if (!anchor) return
  event.preventDefault()
  if (anchor.hasAttribute('download')) return
  const href = anchor.href
  if (/^https?:\/\//i.test(href)) send({ type: 'link', url: href })
}, true)
document.addEventListener('submit', event => event.preventDefault(), true)
// REQ-002.7: the frame's own clipboard write is dropped for its scheme, so a
// copy the user makes hands the selected text to the viewer, which writes it.
document.addEventListener('copy', () => {
  const field = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null
  const fromField = field && ('selectionStart' in field) && typeof field.value === 'string' && field.selectionStart !== null && field.selectionEnd !== null
    ? field.value.slice(field.selectionStart, field.selectionEnd) : ''
  const text = fromField || (getSelection()?.toString() ?? '')
  if (text) send({ type: 'copy', text })
})
document.addEventListener('securitypolicyviolation', event => {
  console.error(`Blocked: ${event.blockedURI || event.violatedDirective}`)
})

// --- Theme (REQ-004) --------------------------------------------------------------

function applyTheme(theme: ArtifactFrameTheme): void {
  const root = document.documentElement
  for (const [name, value] of Object.entries(theme.vars)) root.style.setProperty(name, value)
  root.classList.toggle('dark', theme.type === 'dark')
  root.style.colorScheme = theme.type
  window.dispatchEvent(new Event('artifact:theme'))
}

// --- Rendering --------------------------------------------------------------------

const mount = document.getElementById('artifact-root')!
let root: Root | null = null
let ready = false
let generation = 0
let store: DataStore | null = null
let baseline: unknown = undefined
let hasData = false

function fail(kind: ArtifactFrameErrorKind, message: string, extra: { line?: number; module?: string } = {}): void {
  // Logged either way, so an off-screen screenshot's console capture sees it.
  console.error(message)
  if (ready) return
  send({ type: 'error', kind, message, ...extra })
}

function markReady(id: number): void {
  if (id !== generation || ready) return
  ready = true
  // The data block first, so the viewer has its baseline before any change (REQ-028).
  if (hasData) send({ type: 'data', value: baseline, initial: true })
  send({ type: 'ready' })
}

function newStore(initial: unknown): DataStore {
  store?.dispose()
  const next = createDataStore(initial, value => send({ type: 'data', value }))
  store = next
  setActiveDataStore(next)
  return next
}

class Boundary extends Component<{ id: number; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: Error) {
    const message = error?.message || String(error)
    console.error(`Artifact render failed: ${error?.stack ?? message}`)
    if (!ready) return fail('render', message)
    console.error(`Artifact error: ${message}`)
    // The boundary now shows nothing, so the artifact is no longer on screen:
    // the viewer shows the broken state rather than an empty frame (REQ-006.5).
    if (this.props.id === generation) send({ type: 'error', kind: 'render', message, blank: true })
  }
  componentDidMount() { if (!this.state.failed) markReady(this.props.id) }
  render() { return this.state.failed ? null : this.props.children }
}

function clear(): void {
  generation += 1
  ready = false
  root?.unmount()
  root = null
  mount.replaceChildren()
  mount.removeAttribute('class')
  for (const node of document.head.querySelectorAll('[data-artifact-head]')) node.remove()
  store?.dispose()
  store = null
  setActiveDataStore(null)
  hasData = false
  delete window.artifactData
}

/** The data the store starts from: the user's unsent changes when the viewer
 *  hands them back (REQ-030), else the data block itself. The baseline stays
 *  the data block either way. */
function startingData(block: unknown, restored: unknown): unknown {
  if (restored === undefined) return block
  const checked = checkDataBlock(restored)
  return checked.ok ? checked.value : block
}

async function renderJsx(text: string, id: number, restored?: unknown): Promise<void> {
  const compiled = compileArtifact(text)
  if (!compiled.ok) return fail('compile', compiled.message, compiled.line !== undefined ? { line: compiled.line } : {})
  const loaded = await loadModules(compiled.requires)
  if (id !== generation) return
  if (!loaded.ok) return fail('module', loaded.message, { module: loaded.module })
  const module: { exports: Record<string, unknown> } = { exports: {} }
  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function(ARTIFACT_REQUIRE, 'module', 'exports', compiled.code)(makeRequire(loaded.modules), module, module.exports)
  } catch (error) {
    return fail('render', error instanceof Error ? error.message : String(error))
  }
  if ('data' in module.exports) {
    const checked = checkDataBlock(module.exports.data)
    if (!checked.ok) return fail('data', checked.message)
    hasData = true
    baseline = checked.value
    newStore(startingData(checked.value, restored))
  }
  const Artifact = module.exports.default
  if (typeof Artifact !== 'function' && !(Artifact && typeof Artifact === 'object')) {
    return fail('render', 'The artifact has no default export. Export the component with `export default`.')
  }
  root = createRoot(mount)
  root.render(<Boundary id={id}>{React.createElement(Artifact as React.ComponentType)}</Boundary>)
}

async function renderHtml(text: string, id: number, restored?: unknown): Promise<void> {
  const doc = new DOMParser().parseFromString(text, 'text/html')
  const block = readHtmlDataBlock(doc)
  if (block.present) {
    if (!block.check.ok) return fail('data', block.check.message)
    hasData = true
    baseline = block.check.value
    newStore(startingData(block.check.value, restored))
  }
  window.artifactData = htmlDataApi(() => store)
  for (const node of doc.head.querySelectorAll('style, meta[name="viewport"]')) {
    const copy = document.importNode(node, true) as Element
    copy.setAttribute('data-artifact-head', '')
    document.head.appendChild(copy)
  }
  if (doc.body.className) mount.className = doc.body.className
  const scripts: HTMLScriptElement[] = []
  for (const child of [...doc.body.childNodes]) mount.appendChild(document.importNode(child, true))
  for (const script of [...doc.head.querySelectorAll('script'), ...mount.querySelectorAll('script')]) scripts.push(script as HTMLScriptElement)
  let firstError: string | null = null
  const onError = (event: ErrorEvent) => { firstError ??= event.message }
  window.addEventListener('error', onError)
  try {
    for (const original of scripts) {
      const type = original.getAttribute('type')
      if (type && !/^(text|application)\/(javascript|ecmascript)$|^module$/i.test(type)) continue
      const script = document.createElement('script')
      for (const attribute of original.attributes) script.setAttribute(attribute.name, attribute.value)
      script.textContent = original.textContent
      if (original.isConnected) original.replaceWith(script)
      else { script.setAttribute('data-artifact-head', ''); document.head.appendChild(script) }
    }
  } finally {
    window.removeEventListener('error', onError)
  }
  if (id !== generation) return
  if (firstError) return fail('render', firstError)
  markReady(id)
}

async function renderSource(kind: 'jsx' | 'html', text: string, restored?: unknown): Promise<void> {
  clear()
  const id = generation
  try {
    if (kind === 'html') await renderHtml(text, id, restored)
    else await renderJsx(text, id, restored)
  } catch (error) {
    fail('render', error instanceof Error ? error.message : String(error))
  }
}

// A resize the viewer makes while the user is pressing (its strip appearing) waits for the release.
const heldPointer: ReturnType<typeof trackHeldPointer> = trackHeldPointer(document, holdResizeWhilePressed(window, () => heldPointer.held()))

host.onMessage(message => {
  if (!message || typeof message !== 'object') return
  if (message.type === 'theme') applyTheme(message.theme)
  else if (message.type === 'source' && (message.kind === 'jsx' || message.kind === 'html') && typeof message.text === 'string') void renderSource(message.kind, message.text, message.data)
  else if (message.type === 'data:reset' && hasData) store?.reset(baseline)
  else if (message.type === 'content-size:measure' && ready && typeof message.requestId === 'string') {
    send({ type: 'content-size', requestId: message.requestId, ...measurePanelFit() })
  }
  else if (message.type === 'pointer:released') heldPointer.release()
})
