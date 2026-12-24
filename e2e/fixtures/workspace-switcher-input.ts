// Playwright's CDP chords bypass Electron's before-input-event. Deliver the same
// inputs to the hidden window's real listener, including release of both modifiers.
import type { ElectronApplication } from '@playwright/test'

const IS_MAC = process.platform === 'darwin'

/** One synthetic before-input-event payload: the exact Electron.Input shape
 *  handleWindowSwitcherInput consumes — the objects windowSwitcher.test.ts:74-80
 *  emit onto a webContents. */
export type SyntheticInput = {
  type: 'keyDown' | 'keyUp'
  key: string
  code: string
  meta: boolean
  control: boolean
  alt: boolean
  shift: boolean
  isComposing: boolean
  isAutoRepeat: boolean
}

type Mods = Partial<Pick<SyntheticInput, 'meta' | 'control' | 'alt' | 'shift'>>

export function input(type: SyntheticInput['type'], key: string, code: string, mods: Mods = {}): SyntheticInput {
  return { type, key, code, meta: false, control: false, alt: false, shift: false, isComposing: false, isAutoRepeat: false, ...mods }
}

/** The chord's keyDown — the modifiers ride on the key itself (windowSwitcher.test.ts:83-84). */
export function chordKey(): SyntheticInput {
  return IS_MAC
    ? input('keyDown', '`', 'Backquote', { meta: true, control: true })
    : input('keyDown', 'w', 'KeyW', { control: true, alt: true })
}

/** The two modifier keyUps that end the hold: the intermediate release still carries the
 *  modifier that remains held; the last carries none (windowSwitcher.test.ts:118-120). The
 *  last release commits a session no arrow has steered. */
export function modifierReleases(): SyntheticInput[] {
  return IS_MAC
    ? [input('keyUp', 'Control', 'ControlLeft', { meta: true }), input('keyUp', 'Meta', 'MetaLeft')]
    : [input('keyUp', 'Alt', 'AltLeft', { control: true }), input('keyUp', 'Control', 'ControlLeft')]
}

/** The V8-inspector flake Playwright rewrites to this message (upstream
 *  microsoft/playwright#33737): the main process's busy start-up GC collected the
 *  promise the Node inspector holds weakly for an awaitPromise call, and the
 *  inspector answered "Promise was collected". The call may have executed — the
 *  idempotency guards below make a retry safe. */
export function isContextDestroyed(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('Execution context was destroyed') || message.includes('Promise was collected')
}

/** Retry a main-process call up to three times when the inspector flake hits it;
 *  a later attempt succeeds (upstream #33737). Side-effecting bodies must carry
 *  their own idempotency guard — see sendHostKeys and openSwitcherFromMenu. */
export async function retryMain<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await run()
    } catch (error) {
      if (attempt === 3 || !isContextDestroyed(error)) throw error
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  throw new Error('retryMain: no attempt ran')
}

/** Markers of the main-process effects this worker already performed, so a retry of
 *  a side-effecting evaluate does not perform it twice. The guard lives in the
 *  app's main-process globalThis under the literal key '__switcherE2EEmitted' and
 *  is inlined in each evaluate body: Playwright serializes a pageFunction's
 *  source, so nothing from this module — not even a const — exists where it runs. */

let emissionSeq = 0

/** Deliver key events to a window's before-input-event hook the way the unit tests do
 *  (windowSwitcher.test.ts:74-80): the fake event only needs preventDefault, which the
 *  handler calls for steering keys. CDP cannot deliver these chords (see the file
 *  header). The emission marker makes a retry safe: a burst whose response was lost
 *  after the events already reached the handler must not be emitted twice — a second
 *  keyDown would move the highlight. */
export async function sendHostKeys(f: { app: ElectronApplication }, windowId: number, inputs: SyntheticInput[]): Promise<void> {
  emissionSeq += 1
  const marker = `emit-${emissionSeq}`
  await retryMain(() => f.app.evaluate(({ BrowserWindow }, payload) => {
    const win = BrowserWindow.fromId(payload.windowId)
    if (!win || win.isDestroyed()) throw new Error(`no live window ${payload.windowId}`)
    const scope = globalThis as unknown as { __switcherE2EEmitted?: Set<string> }
    if (!scope.__switcherE2EEmitted) scope.__switcherE2EEmitted = new Set()
    if (scope.__switcherE2EEmitted.has(payload.marker)) return
    scope.__switcherE2EEmitted.add(payload.marker)
    for (const item of payload.inputs) {
      win.webContents.emit('before-input-event', { preventDefault: () => {} }, item)
    }
  }, { windowId, inputs, marker }))
}
