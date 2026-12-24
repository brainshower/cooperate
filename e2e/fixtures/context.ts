// Context Service e2e helpers (Requirements REQ-031 AC2, Test Plan §2.3).
//
//   readoutChord()      — the host platform's default readout binding for
//                         page.keyboard.press (renderer listener path)
//   pressInGuest()      — inject a key press into a guest WebContents (a
//                         browser WebContentsView or an extension <webview>)
//                         through app.evaluate + webContents.sendInputEvent,
//                         so main's before-input-event hook runs
//   lastCapture()       — window.__cateE2E.lastContextCapture() for a page

import type { ElectronApplication, Page } from 'playwright'
import type { CaptureRecord } from '../../src/shared/contextCapture'

export type Chord = { key: string; modifiers: Array<'meta' | 'control' | 'alt' | 'shift'> }

const IS_MAC = process.platform === 'darwin'

/** The default readout chord on this platform (REQ-022 AC2). */
export function readoutChord(): Chord {
  return IS_MAC ? { key: 'e', modifiers: ['meta', 'control'] } : { key: 'e', modifiers: ['control', 'alt'] }
}

/** The default copy chord on this platform. */
export function copyChord(): Chord {
  return IS_MAC ? { key: 'c', modifiers: ['meta', 'control'] } : { key: 'c', modifiers: ['control', 'alt'] }
}

/** The OTHER platform's default readout chord — must do nothing here (T-E-020). */
export function foreignReadoutChord(): Chord {
  return IS_MAC ? { key: 'e', modifiers: ['control', 'alt'] } : { key: 'e', modifiers: ['meta', 'control'] }
}

/** A chord as page.keyboard.press expects it. */
export function pressString(chord: Chord): string {
  const names = { meta: 'Meta', control: 'Control', alt: 'Alt', shift: 'Shift' }
  return [...chord.modifiers.map((modifier) => names[modifier]), chord.key].join('+')
}

/** Press a chord on the renderer's focused surface. */
export async function pressChord(page: Page, chord: Chord): Promise<void> {
  await page.keyboard.press(pressString(chord))
}

/** Inject a chord into the guest WebContents whose URL starts with `urlPrefix`,
 *  so `before-input-event` fires in main. Resolves false when no such guest. */
export async function pressInGuest(app: ElectronApplication, urlPrefix: string, chord: Chord): Promise<boolean> {
  return app.evaluate(({ webContents }, input) => {
    const guest = webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && contents.getURL().startsWith(input.urlPrefix))
    if (!guest) return false
    guest.focus()
    const modifiers = input.modifiers as Array<'meta' | 'control' | 'alt' | 'shift'>
    guest.sendInputEvent({ type: 'keyDown', keyCode: input.key, modifiers })
    guest.sendInputEvent({ type: 'char', keyCode: input.key, modifiers })
    guest.sendInputEvent({ type: 'keyUp', keyCode: input.key, modifiers })
    return true
  }, { urlPrefix, key: chord.key, modifiers: chord.modifiers })
}

export type GuestKeyEvent = { type: 'keyDown' | 'keyUp'; key: string; modifiers?: Array<'meta' | 'control' | 'alt' | 'shift'> }

/** Phase 13 (Test Plan §2.3): inject individual keyDown / keyUp events into the
 *  guest whose URL starts with `urlPrefix`, in order, `gapMs` apart so main's
 *  switcher-open flag (reported by the renderer over IPC) has caught up before
 *  the next key. Held-modifier sequences for the switcher need this; a bare
 *  modifier key like 'Control' is sent as its own keyDown / keyUp. */
export async function sendGuestKeys(app: ElectronApplication, urlPrefix: string, events: GuestKeyEvent[], gapMs = 80): Promise<boolean> {
  return app.evaluate(async ({ webContents }, input) => {
    const guest = webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && contents.getURL().startsWith(input.urlPrefix))
    if (!guest) return false
    guest.focus()
    for (const event of input.events) {
      guest.sendInputEvent({ type: event.type, keyCode: event.key, modifiers: (event.modifiers ?? []) as Array<'meta' | 'control' | 'alt' | 'shift'> })
      await new Promise((resolve) => setTimeout(resolve, input.gapMs))
    }
    return true
  }, { urlPrefix, events, gapMs })
}

/** Read a value from the guest page (e.g. its recorded keys). */
export async function guestEval<T>(app: ElectronApplication, urlPrefix: string, expression: string): Promise<T | null> {
  return app.evaluate(async ({ webContents }, input) => {
    const guest = webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && contents.getURL().startsWith(input.urlPrefix))
    if (!guest) return null
    return guest.executeJavaScript(input.expression) as Promise<T>
  }, { urlPrefix, expression })
}

/** Whether a guest WebContents with that URL prefix exists (and is focused). */
export async function guestFocused(app: ElectronApplication, urlPrefix: string): Promise<boolean> {
  return app.evaluate(({ webContents }, prefix) => {
    const guest = webContents.getAllWebContents().find((contents) => !contents.isDestroyed() && contents.getURL().startsWith(prefix))
    return !!guest && guest.isFocused()
  }, urlPrefix)
}

export function lastCapture(page: Page): Promise<CaptureRecord | null> {
  return page.evaluate(() => window.__cateE2E!.lastContextCapture())
}

// -----------------------------------------------------------------------------
// Phase 7.2 — clipboard flavors and the copy chord's confirmation
// -----------------------------------------------------------------------------

/** Both clipboard flavors as main sees them (REQ-033). */
export async function clipboardFlavors(app: ElectronApplication): Promise<{ text: string; html: string }> {
  return app.evaluate(({ clipboard }) => ({ text: clipboard.readText(), html: clipboard.readHTML() }))
}

/** Decode the payload embedded in the HTML flavor the way the composer does
 *  (base64 → UTF-8 bytes → JSON), or null when the flavor carries none. */
export function decodeClipboardHtml(html: string): unknown {
  const match = /data-cate-context="([^"]+)"/.exec(html)
  if (!match) return null
  return JSON.parse(Buffer.from(match[1], 'base64').toString('utf8'))
}

/** Put a sentinel on the clipboard so "nothing written" is observable. */
export async function primeClipboard(app: ElectronApplication, text = 'sentinel'): Promise<void> {
  await app.evaluate(({ clipboard }, value) => clipboard.writeText(value), text)
}

/** Paste the OS clipboard into the focused element of `page` through the
 *  window's native paste command, so the real `paste` event (with its
 *  text/html flavor) reaches the composer. */
export async function pasteFromClipboard(app: ElectronApplication, page: Page): Promise<void> {
  const native = await app.browserWindow(page)
  await native.evaluate((win) => win.webContents.paste())
  await native.dispose()
}
