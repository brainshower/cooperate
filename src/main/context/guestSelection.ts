import { session, type WebContents } from 'electron'
import { ARTIFACT_FRAME_PARTITION, isArtifactFrameUrl } from '../../shared/artifacts'
import { getProxyOrigin } from '../extensions/proxyServer'

const CONTEXT_WORLD = 1009

// This function is serialized into an isolated Chromium world. It captures
// only element references between requests, and has no access to Electron.
export function installSelectionReader() {
  const scope = globalThis as typeof globalThis & { cooperateReadSelection?: () => unknown }
  if (scope.cooperateReadSelection) return

  const marker = '[data-context-id][data-context-label]'
  const named = '[id][aria-label]'
  let clicked: Array<{ element: Element; id: string }> = []
  let focusChangedSincePointer = true
  const ancestry = (node: Node | null): Element[] => {
    const elements: Element[] = []
    let element = node instanceof Element ? node : node?.parentElement
    while (element && element !== document.body && element !== document.documentElement) {
      elements.unshift(element)
      const root = element.getRootNode()
      element = element.parentElement ?? (root instanceof ShadowRoot ? root.host : null)
    }
    return elements
  }
  const isTarget = (element: Element) => element.matches(marker) || element.matches(named)
  const itemId = (element: Element) => (element.getAttribute('data-context-id') ?? element.id).trim()
  window.addEventListener('pointerdown', event => {
    if (!event.isTrusted || !event.isPrimary) return
    focusChangedSincePointer = false
    const target = event.composedPath()[0]
    clicked = target instanceof Node
      ? ancestry(target).filter(isTarget).map(element => ({ element, id: itemId(element) }))
      : []
  }, true)
  window.addEventListener('focusin', () => { focusChangedSincePointer = true }, true)

  scope.cooperateReadSelection = () => {
    let focus = document.activeElement
    while (focus?.shadowRoot?.activeElement) focus = focus.shadowRoot.activeElement
    const field = focus instanceof HTMLTextAreaElement || focus instanceof HTMLInputElement ? focus : null
    const selection = document.getSelection()
    let text = ''
    let path: Element[]
    if (field && field.type !== 'password' && field.selectionStart != null && field.selectionEnd != null && field.selectionStart !== field.selectionEnd) {
      text = field.value.slice(field.selectionStart, field.selectionEnd)
      path = ancestry(field)
    } else if (!field && selection && !selection.isCollapsed && selection.rangeCount) {
      text = selection.toString()
      const range = selection.getRangeAt(0)
      path = ancestry(range.commonAncestorContainer)
    } else {
      const focused = ancestry(focus)
      const clickedPath = clicked.filter(({ element, id }) => element.isConnected && itemId(element) === id).map(({ element }) => element)
      const explicit = document.querySelectorAll(marker + '[data-context-selected="true"]')
      path = focusChangedSincePointer && focused.some(isTarget) ? focused
        : clickedPath.length ? clickedPath
        : explicit.length === 1 ? ancestry(explicit[0])
        : []
    }
    const items = path.filter(isTarget).slice(-6).flatMap(element => {
      const id = itemId(element)
      const label = (element.getAttribute('data-context-label') ?? element.getAttribute('aria-label') ?? '').trim()
      return id && id.length <= 256 && label ? [{ id, label: label.slice(0, 160) }] : []
    })
    return { items, text: text.trim() ? text.slice(0, 2002) : '' }
  }
}

const installScript = `(${installSelectionReader.toString()})()`
const readScript = `${installScript}; globalThis.cooperateReadSelection()`

export function supportsGuestContext(contents: WebContents): boolean {
  if (contents.isDestroyed() || contents.getType() !== 'webview' || !contents.hostWebContents) return false
  const url = contents.getURL()
  if (isArtifactFrameUrl(url)) return contents.session === session.fromPartition(ARTIFACT_FRAME_PARTITION)
  try { return new URL(url).origin === getProxyOrigin() } catch { return false }
}

const documentGenerations = new WeakMap<WebContents, number>()

export function trackGuestSelectionTarget(contents: WebContents): void {
  contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) documentGenerations.set(contents, (documentGenerations.get(contents) ?? 0) + 1)
  })
  contents.on('dom-ready', () => {
    if (supportsGuestContext(contents)) void contents.executeJavaScriptInIsolatedWorld(CONTEXT_WORLD, [{ code: installScript }]).catch(() => undefined)
  })
}

export async function readGuestContext(contents: WebContents): Promise<unknown> {
  const generation = documentGenerations.get(contents)
  const result: unknown = await contents.executeJavaScriptInIsolatedWorld(CONTEXT_WORLD, [{ code: readScript }])
  return generation === documentGenerations.get(contents) && supportsGuestContext(contents) ? result : null
}
