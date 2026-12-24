import { randomUUID } from 'node:crypto'
import { ipcMain, type WebContents } from 'electron'
import { VOICE_GUEST_TARGET } from '../../shared/ipc-channels'
import type { GuestDictationRequest } from '../../shared/voice'
import { guestDictationEdit } from './guestDictationEdit'

// Separate from the page (world 0) and Electron's preload (world 999).
const DICTATION_WORLD = 1001
/** Words as you speak are a few sentences; a longer string is not one. */
const LIVE_TEXT_MAX = 20_000

interface CapturedTarget {
  host: WebContents
  guest: WebContents
  eligible: () => boolean
  captured: Promise<boolean>
  unclaimed: ReturnType<typeof setTimeout>
}
const targets = new Map<string, CapturedTarget>()
const observed = new WeakSet<WebContents>()

/** The dictation colour as the window resolved it: a hex or rgb() colour, nothing else. */
const TINT_COLOR = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\))$/i

async function edit(guest: WebContents, action: 'capture' | 'insert' | 'release' | 'live', id: string, text?: string, tail?: number, tint?: string): Promise<boolean> {
  try {
    if (guest.isDestroyed()) return false
    const args = [action, id, text, tail, tint].map(arg => JSON.stringify(arg) ?? 'undefined').join(',')
    const result = await guest.executeJavaScriptInIsolatedWorld(DICTATION_WORLD, [
      { code: `(${guestDictationEdit.toString()})(${args})` },
    ])
    return result === true
  } catch {
    return false
  }
}

function takeTarget(id: string, target: CapturedTarget): void {
  clearTimeout(target.unclaimed)
  targets.delete(id)
}

function release(id: string, target: CapturedTarget): void {
  takeTarget(id, target)
  void target.captured.then(captured => {
    if (captured && target.eligible()) return edit(target.guest, 'release', id)
  })
}

/** Called from before-input-event, before forwarding the key to the host. */
export function captureGuestDictation(host: WebContents, guest: WebContents, eligible: () => boolean): string {
  for (const contents of [host, guest]) {
    if (observed.has(contents)) continue
    observed.add(contents)
    contents.once('destroyed', () => clearGuestDictationFor(contents))
    contents.on('render-process-gone', () => clearGuestDictationFor(contents))
    contents.on('did-start-navigation', event => {
      if (event.isMainFrame && !event.isSameDocument) clearGuestDictationFor(contents)
    })
  }
  const id = randomUUID()
  const captured = edit(guest, 'capture', id)
  const target: CapturedTarget = {
    host, guest, eligible, captured,
    // A shortcut before the host listener mounts has no turn to release it.
    unclaimed: setTimeout(() => release(id, target), 30_000),
  }
  targets.set(id, target)
  void captured.then(found => { if (!found && targets.get(id) === target) takeTarget(id, target) })
  return id
}

/** Drop IDs immediately when either renderer is replaced or goes away. */
function clearGuestDictationFor(contents: WebContents): void {
  for (const [id, target] of targets) {
    if (target.host === contents) release(id, target)
    else if (target.guest === contents) takeTarget(id, target)
  }
}

export function registerGuestDictation(): void {
  ipcMain.handle(VOICE_GUEST_TARGET, async (event, request: GuestDictationRequest) => {
    if (typeof request?.id !== 'string' || event.senderFrame !== event.sender.mainFrame) return false
    const target = targets.get(request.id)
    if (!target || target.host !== event.sender) return false
    if (request.action === 'retain') {
      clearTimeout(target.unclaimed)
      return true
    }
    if (request.action === 'release') {
      release(request.id, target)
      return true
    }
    if (request.action === 'live') {
      // Words as you speak: typed in place, the target kept for the final text.
      if (typeof request.text !== 'string' || !request.text.trim() || request.text.length > LIVE_TEXT_MAX) return false
      if (!await target.captured || targets.get(request.id) !== target || !target.eligible()) return false
      // The words that may still change are tinted in the dictation colour, as in the app's own boxes.
      const tinted = Number.isInteger(request.tail) && request.tail! > 0 && typeof request.tint === 'string' && TINT_COLOR.test(request.tint.trim())
      return tinted ? edit(target.guest, 'live', request.id, request.text, Math.min(request.tail!, request.text.length), request.tint!.trim())
        : edit(target.guest, 'live', request.id, request.text)
    }
    if (request.action !== 'insert' || typeof request.text !== 'string' || !request.text.trim()) return false
    const captured = await target.captured
    if (!captured || targets.get(request.id) !== target) return false
    takeTarget(request.id, target)
    if (!target.eligible()) return false
    return edit(target.guest, 'insert', request.id, request.text)
  })
}
