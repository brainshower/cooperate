// Browser-guest preload — deliberately tiny and one-way. Remote pages receive
// no API. It reports semantic human writes and password-field focus, using
// an opaque marker shared with the main-process agent-browser autofill path.

import { ipcRenderer, webFrame } from 'electron'

// Keep this preload self-contained. Sharing the IPC constants module with the
// renderer preload makes electron-vite emit a chunk that Electron's sandboxed
// preload loader cannot require.
const BROWSER_VIEW_GUEST_MESSAGE = 'browserView:guestMessage'

// Match Cate's thin, rounded panel scrollbar inside remote browser pages. The
// guest cannot inherit renderer theme variables, so these colors mirror the
// dark theme's --scrollbar-thumb tokens from globals.css.
webFrame.insertCSS(`
  ::-webkit-scrollbar {
    width: 8px !important;
    height: 8px !important;
  }
  ::-webkit-scrollbar-track {
    background: transparent !important;
  }
  ::-webkit-scrollbar-thumb {
    background-color: rgba(255, 255, 255, 0.12) !important;
    border-radius: 9999px !important;
    border-top: 2px solid transparent !important;
    border-bottom: 2px solid transparent !important;
    border-left: 3px solid transparent !important;
    border-right: 1px solid transparent !important;
    background-clip: padding-box !important;
  }
  ::-webkit-scrollbar-thumb:hover {
    background-color: rgba(255, 255, 255, 0.20) !important;
  }
`)

/** How this page tells its panel it refused an input (main relays it). */
function reportRefusedInput(): void {
  ipcRenderer.send(BROWSER_VIEW_GUEST_MESSAGE, 'cooperate:refused-input', {})
}

// Keep this block the same in extensionHost.ts, artifactFrame.ts and browserGuest.ts
// (guestWatching.test.ts checks it); renderer/canvas/webviewWatching.ts sends the
// state. While this screen watches (Always-On Server Fixes REQ-012 AC3), the page
// takes no input: its own handlers never see a press, key, paste or drop, so its
// program is never asked. The wheel passes, unless the state gives a `wheelGap`
// (a local browser panel's page, REQ-013 AC5: its page is the server's, shared by
// every screen); then it is refused and reported once per gesture, a gesture
// ending after `wheelGap` ms of quiet. Modifiers, copy and the keys of the actions
// that change nothing (`pass`) pass. Each refused gesture is reported once.
type WatchingChord = { key: string; command: boolean; shift: boolean; option: boolean; control: boolean }
let watchingInput = false
let watchingPass: WatchingChord[] = []
let watchingMac = true
let watchingWheelGap = 0
let watchingWheelAt = Number.NEGATIVE_INFINITY
ipcRenderer.on('cooperate:watching', (_event, state: unknown) => {
  const next = state && typeof state === 'object' ? state as { watching?: unknown; pass?: unknown; platform?: unknown; wheelGap?: unknown } : {}
  watchingInput = next.watching === true
  watchingPass = Array.isArray(next.pass) ? next.pass as WatchingChord[] : []
  watchingMac = next.platform !== 'linux' && next.platform !== 'win32'
  watchingWheelGap = typeof next.wheelGap === 'number' && next.wheelGap > 0 ? next.wheelGap : 0
  if (watchingInput && document.activeElement instanceof HTMLElement) document.activeElement.blur()
})
const WATCHING_CODES: Record<string, string> = {
  Equal: '=', Minus: '-', Comma: ',', Period: '.', Slash: '/', Backquote: '`', BracketLeft: '[', BracketRight: ']',
  Semicolon: ';', Quote: "'", Backslash: '\\', Space: ' ', Tab: '\t', Enter: '\r',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
}
function watchingKeyPasses(event: KeyboardEvent): boolean {
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return true
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'c') return true
  if (event.type !== 'keydown') return false
  const code = event.code ?? ''
  const key = code.startsWith('Key') ? code.slice(3).toLowerCase()
    : code.startsWith('Digit') ? code.slice(5) : WATCHING_CODES[code] ?? event.key
  return watchingPass.some(chord => chord.key === key && chord.shift === event.shiftKey && chord.option === event.altKey
    && (watchingMac ? chord.command === event.metaKey && chord.control === event.ctrlKey
      : !event.metaKey && (chord.command || chord.control) === event.ctrlKey))
}
const WATCHING_REFUSED = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu',
  'touchstart', 'touchend', 'keydown', 'keypress', 'keyup', 'beforeinput', 'paste', 'cut', 'drop', 'dragstart', 'dragover']
const WATCHING_FLASHES = new Set(['pointerdown', 'keydown', 'paste', 'drop', 'contextmenu'])
window.addEventListener('wheel', (event) => {
  if (!watchingInput || watchingWheelGap === 0) return
  event.preventDefault()
  event.stopImmediatePropagation()
  if (event.timeStamp - watchingWheelAt > watchingWheelGap) reportRefusedInput()
  watchingWheelAt = event.timeStamp
}, { capture: true, passive: false })
for (const type of WATCHING_REFUSED) {
  window.addEventListener(type, (event) => {
    if (!watchingInput || (event instanceof KeyboardEvent && watchingKeyPasses(event))) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (WATCHING_FLASHES.has(type) && !(event instanceof KeyboardEvent && event.repeat)) reportRefusedInput()
  }, { capture: true, passive: false })
}

const CHANNEL = 'cate-browser-password-focus'
const HUMAN_WRITE_CHANNEL = 'cate-browser-human-write'
const TARGET_ATTRIBUTE = 'data-cate-autofill-target'
let marked: HTMLInputElement | null = null
// A DOM click alone says nothing about whether the page was changed. Only
// report semantic writes; custom controls without a detectable effect remain
// inspectable and can be controlled using explicit takeover.
function eventElement(event: Event): Element | undefined {
  return event.composedPath().find((target): target is Element => target instanceof Element)
}
function reportWrite(action: 'type' | 'change' | 'submit' | 'navigate'): void {
  ipcRenderer.send(BROWSER_VIEW_GUEST_MESSAGE, HUMAN_WRITE_CHANNEL, { action })
}
function editable(target: Element | undefined): boolean {
  if (target instanceof HTMLTextAreaElement) return !target.readOnly && !target.disabled
  if (target instanceof HTMLInputElement) return !target.readOnly && !target.disabled
    && ['text', 'search', 'url', 'tel', 'email', 'password', 'number', 'date', 'time', 'datetime-local', 'month', 'week'].includes(target.type)
  return !!target?.closest('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]')
    && !target.closest('[contenteditable="false"]')
}
document.addEventListener('input', event => {
  if (event.isTrusted && editable(eventElement(event))) reportWrite('type')
}, true)
document.addEventListener('change', event => {
  const target = eventElement(event)
  if (!event.isTrusted) return
  if ((target instanceof HTMLSelectElement && !target.disabled)
    || (target instanceof HTMLInputElement && !target.disabled && !target.readOnly
      && ['checkbox', 'radio', 'range', 'color', 'file'].includes(target.type))) reportWrite('change')
}, true)

// requestSubmit() can itself generate a trusted submit event. Require a human
// submit-button activation or Enter in the form within the same event turn.
let submittingForm: HTMLFormElement | null = null
function armSubmit(form: HTMLFormElement | null) {
  submittingForm = form
  setTimeout(() => { if (submittingForm === form) submittingForm = null }, 0)
}
document.addEventListener('keydown', event => {
  if (!event.isTrusted || event.key !== 'Enter' || event.isComposing) return
  const target = eventElement(event)
  if (target instanceof HTMLInputElement) armSubmit(target.form)
}, true)
document.addEventListener('submit', event => {
  if (event.isTrusted && event.target === submittingForm) {
    submittingForm = null
    reportWrite('submit')
  }
}, true)
document.addEventListener('click', event => {
  if (!event.isTrusted || event.button !== 0) return
  const target = eventElement(event)
  const submitter = target?.closest('button, input')
  if ((submitter instanceof HTMLButtonElement && submitter.type === 'submit' && !submitter.disabled)
    || (submitter instanceof HTMLInputElement && ['submit', 'image'].includes(submitter.type) && !submitter.disabled)) armSubmit(submitter.form)
  const link = target?.closest('a[href], area[href]')
  if (!link || link.hasAttribute('download')) return
  const href = link.getAttribute('href') ?? ''
  if (/^\s*javascript:/i.test(href)) return
  // Append a final bubble listener after the page's existing handlers. Capture
  // microtasks are too early to see preventDefault; a timer is too late when
  // navigation unloads this document. A custom control stopping propagation
  // remains unclassified rather than forcing an inspection takeover.
  const finish = (bubbled: Event) => {
    if (bubbled !== event) return
    window.removeEventListener('click', finish)
    if (!event.defaultPrevented) reportWrite('navigate')
  }
  window.addEventListener('click', finish)
  setTimeout(() => window.removeEventListener('click', finish), 0)
}, true)

document.addEventListener('focusin', (event) => {
  const input = event.target
  if (!(input instanceof HTMLInputElement) || input.type.toLowerCase() !== 'password') return

  if (marked && marked !== input) marked.removeAttribute(TARGET_ATTRIBUTE)
  const targetId = crypto.randomUUID()
  input.setAttribute(TARGET_ATTRIBUTE, targetId)
  marked = input

  const rect = input.getBoundingClientRect()
  ipcRenderer.send(BROWSER_VIEW_GUEST_MESSAGE, CHANNEL, {
    targetId,
    rect: {
      left: rect.left,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    },
  })
}, true)
