import { EventEmitter } from 'node:events'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { afterEach, expect, vi, test } from 'vitest'
import { VOICE_GUEST_TARGET } from '../../shared/ipc-channels'
import type { GuestDictationRequest } from '../../shared/voice'
import { captureGuestDictation, registerGuestDictation } from './guestDictation'

const { handle } = vi.hoisted(() => ({
  handle: vi.fn<(channel: string, handler: (event: IpcMainInvokeEvent, request: GuestDictationRequest) => Promise<boolean>) => void>(),
}))
vi.mock('electron', () => ({ ipcMain: { handle } }))

function contents() {
  return Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld: vi.fn(async () => true),
  })
}

function fixture() {
  const host = contents()
  const guest = contents()
  registerGuestDictation()
  const [channel, invoke] = handle.mock.lastCall!
  expect(channel).toBe(VOICE_GUEST_TARGET)
  const id = captureGuestDictation(host as unknown as WebContents, guest as unknown as WebContents, () => true)
  const event = (sender = host, senderFrame = sender.mainFrame) => ({ sender, senderFrame }) as unknown as IpcMainInvokeEvent
  return { host, guest, id, invoke, event }
}

afterEach(() => handle.mockClear())

test('accepts the edit once and only from the main frame of the owning window', async () => {
  const { guest, id, invoke, event } = fixture()
  const request = { id, action: 'insert', text: 'spoken' } as const
  await expect(invoke(event(contents()), request)).resolves.toBe(false)
  await expect(invoke(event(undefined, {}), request)).resolves.toBe(false)
  await expect(invoke(event(), request)).resolves.toBe(true)
  await expect(invoke(event(), request)).resolves.toBe(false)
  expect(guest.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2)
})

test('invalidates the target when the guest reloads', async () => {
  const { guest, id, invoke, event } = fixture()
  await expect(invoke(event(), { id, action: 'retain' })).resolves.toBe(true)
  guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  await expect(invoke(event(), { id, action: 'insert', text: 'spoken' })).resolves.toBe(false)
  expect(guest.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(1)
})

// Voice Models Test Plan T-I-014 (Build Spec C-09): the page gets the tail and the dictation colour
// only in a colour's own form, so nothing but a colour reaches the page's script.
test('T-I-014 live words carry the tail and the dictation colour to the page; anything else is not passed on', async () => {
  const { guest, id, invoke, event } = fixture()
  const code = () => (guest.executeJavaScriptInIsolatedWorld.mock.lastCall as unknown as [number, { code: string }[]])[1][0].code
  await expect(invoke(event(), { id, action: 'live', text: 'first second', tail: 6, tint: ' #2dd4bf' })).resolves.toBe(true)
  expect(code()).toMatch(/\("live","[^"]+","first second",6,"#2dd4bf"\)$/)
  await expect(invoke(event(), { id, action: 'live', text: 'first second', tail: 6, tint: 'red;background:url(x)' })).resolves.toBe(true)
  expect(code()).toMatch(/\("live","[^"]+","first second",undefined,undefined\)$/)
  await expect(invoke(event(), { id, action: 'live', text: 'first', tail: 99, tint: 'rgb(15, 138, 126)' })).resolves.toBe(true)
  expect(code()).toMatch(/\("live","[^"]+","first",5,"rgb\(15, 138, 126\)"\)$/)
})
