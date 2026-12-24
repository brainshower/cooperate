// @vitest-environment jsdom
// Add a server and the sign-in steps — Phase 23.4 (Remote Works Like Local REQ-029 AC1
// to AC3, AC6, AC7; REQ-030 AC4; Build Spec C-42, C-43). Each state of Spec §7.4 shows
// its step with the boards' wording and buttons; the answers go back to the attempt.
// Test Plan: remote-works-like-local §4.5.9
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ServerSignInFlow, type ServerSignInFlowProps } from './ServerSignInFlow'
import { addressTarget } from './AddServerSteps'
import { COPIED_HOLD_MS } from './SignInSteps'
import type { SignInAnswer, SignInState, SignInStateEvent } from '../../shared/serverSignIn'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let host: HTMLDivElement
let root: Root
let push: ((event: SignInStateEvent) => void) | null
let answers: SignInAnswer[]
let onConnected: ReturnType<typeof vi.fn>
let onCancel: ReturnType<typeof vi.fn>
const api = {
  runtimeSshHosts: vi.fn(async () => [] as Array<{ alias: string; host: string; user?: string }>),
  serverSignInStart: vi.fn(async () => ({ ok: true as const, attemptId: 'a1' })),
  serverSignInAnswer: vi.fn(async (_id: string, answer: SignInAnswer) => { answers.push(answer); return true }),
  onServerSignInState: vi.fn((callback: (event: SignInStateEvent) => void) => { push = callback; return () => { push = null } }),
  runtimePickSshKey: vi.fn(async () => '/Users/sam/.ssh/id_studio'),
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  answers = []
  push = null
  onConnected = vi.fn()
  onCancel = vi.fn()
  Object.values(api).forEach(fn => fn.mockClear())
  api.runtimeSshHosts.mockImplementation(async () => [])
  Object.assign(window, { electronAPI: api })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  vi.useRealTimers()
})

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T & HTMLElement>(selector)
const step = () => $('[data-chooser-step]')!.getAttribute('data-chooser-step')
const title = () => $('[data-chooser-step] h1')?.textContent
const footer = () => [...document.querySelectorAll('.chooser-step-footer button')].map(b => b.textContent?.trim())
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === name)!
const state = (next: SignInState) => act(() => { push!({ attemptId: 'a1', state: next }) })

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => { setter.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
}

async function draw(props: Partial<ServerSignInFlowProps> = {}) {
  act(() => root.render(<ServerSignInFlow purpose="add" onConnected={onConnected} onCancel={onCancel} {...props} />))
  await flush()
}

/** A1 filled and Continue: the attempt starts for sam@studio.local. */
async function continueFrom(address = 'studio.local', account = 'sam') {
  await draw()
  type($<HTMLInputElement>('[data-add-server-address]')!, address)
  type($<HTMLInputElement>('[data-add-server-account]')!, account)
  await act(async () => { $('[data-chooser-continue]')!.click() })
  await flush()
}

const TECHNICAL = /authorized_keys|askpass|BatchMode|known_hosts|runtime|daemon|\bPi\b|the app\b/i

describe('T-I-23.4.25 A1, the address', () => {
  it('T-I-23.4.25 Address and Account name, Continue only with both; the address focused; Back leaves with nothing started (AC1, AC6)', async () => {
    await draw()
    expect(step()).toBe('add-server-a1')
    expect(title()).toBe('Add a server')
    expect(document.activeElement).toBe($('[data-add-server-address]'))
    expect($('[data-add-server-saved-host]')).toBeNull()
    expect(button('Continue').disabled).toBe(true)
    type($<HTMLInputElement>('[data-add-server-address]')!, 'studio.local')
    expect(button('Continue').disabled).toBe(true)
    type($<HTMLInputElement>('[data-add-server-account]')!, 'sam')
    expect(button('Continue').disabled).toBe(false)
    act(() => $('[data-chooser-back]')!.click())
    expect(onCancel).toHaveBeenCalledOnce()
    expect(api.serverSignInStart).not.toHaveBeenCalled()
  })

  it('T-I-23.4.25 Continue checks the format only: a bad address says so and starts nothing; a port is kept unless it is 22 (AC1)', async () => {
    await draw()
    type($<HTMLInputElement>('[data-add-server-address]')!, 'studio local:99999')
    type($<HTMLInputElement>('[data-add-server-account]')!, 'sam')
    act(() => button('Continue').click())
    expect($('[role="alert"]')!.textContent).toBe('Enter a computer name or address, with an optional :port.')
    expect(api.serverSignInStart).not.toHaveBeenCalled()
    expect(addressTarget({ address: 'studio.local:2222', account: 'sam' })).toStrictEqual({ user: 'sam', host: 'studio.local', port: 2222 })
    expect(addressTarget({ address: '192.168.1.20:22', account: 'sam' })).toStrictEqual({ user: 'sam', host: '192.168.1.20' })
    expect(addressTarget({ address: '[fe80::1]:2200', account: 'sam' })).toStrictEqual({ user: 'sam', host: 'fe80::1', port: 2200 })
    expect(addressTarget({ address: 'studio.local:0', account: 'sam' })).toBeNull()
    expect(addressTarget({ address: 'studio.local', account: 'sam smith' })).toBeNull()
  })

  it('T-I-23.4.25 Saved host… lists the SSH config\'s hosts and fills the address and account from one (AC1)', async () => {
    api.runtimeSshHosts.mockImplementation(async () => [{ alias: 'studio', host: 'studio.local', user: 'sam' }, { alias: 'nas', host: '10.0.0.5' }])
    await draw()
    const select = $<HTMLSelectElement>('[data-add-server-saved-host]')!
    expect([...select.options].map(option => option.textContent)).toStrictEqual(['Saved host…', 'studio', 'nas'])
    act(() => { select.value = 'studio'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    expect($<HTMLInputElement>('[data-add-server-address]')!.value).toBe('studio')
    expect($<HTMLInputElement>('[data-add-server-account]')!.value).toBe('sam')
  })
})

describe('T-I-23.4.25 each state shows its step', () => {
  it('T-I-23.4.25 A2: the fingerprint, said once with its words; Continue answers confirm (AC2, AC7)', async () => {
    await continueFrom()
    expect(api.serverSignInStart).toHaveBeenCalledWith({ user: 'sam', host: 'studio.local' }, 'add')
    state({ state: 'confirm-fingerprint', server: 'studio.local', fingerprint: 'SHA256:abc123', keyType: 'ssh-ed25519' })
    expect(step()).toBe('add-server-a2')
    expect($('[data-fingerprint]')!.textContent).toBe('SHA256:abc123')
    expect(document.body.textContent).toContain('Connecting to studio.local for the first time. Its fingerprint is:')
    expect(footer()).toStrictEqual(['Cancel', 'Continue'])
    expect(document.activeElement).toBe(button('Continue'))
    act(() => button('Continue').click())
    expect(answers).toStrictEqual([{ kind: 'confirm' }])
  })

  it('T-I-23.4.25 A3: identity changed never offers to connect; Close focused; Clear the saved identity answers (REQ-013 AC4, AC5)', async () => {
    await continueFrom()
    state({ state: 'identity-changed', server: 'studio.local' })
    expect(step()).toBe('add-server-a3')
    expect(title()).toBe("studio.local's identity has changed")
    expect(footer()).toStrictEqual(['Clear the saved identity', 'Close'])
    expect(document.activeElement).toBe(button('Close'))
    act(() => button('Clear the saved identity').click())
    expect(answers).toStrictEqual([{ kind: 'clear-identity' }])
  })

  it('T-I-23.4.25 A4: not accepting connections — one system\'s instruction when known, both when not; Try again answers', async () => {
    await continueFrom()
    state({ state: 'not-accepting', server: 'studio.local', system: 'darwin' })
    expect(step()).toBe('add-server-a4')
    // A step with no focus of its own focuses its primary (keyboard use stays in the card).
    expect(document.activeElement).toBe(button('Try again'))
    expect([...document.querySelectorAll('[data-not-accepting]')].map(el => el.getAttribute('data-not-accepting'))).toStrictEqual(['darwin'])
    expect(document.body.textContent).toContain('System Settings › General › Sharing › Remote Login')
    state({ state: 'not-accepting', server: 'studio.local' })
    expect([...document.querySelectorAll('[data-not-accepting]')].map(el => el.getAttribute('data-not-accepting'))).toStrictEqual(['darwin', 'linux'])
    act(() => button('Try again').click())
    expect(answers).toStrictEqual([{ kind: 'try-again' }])
  })

  it('T-I-23.4.25 A5: a normal password field with its help line, focused; Sign in sends it once and the field keeps nothing (AC3; INV-01)', async () => {
    await continueFrom()
    state({ state: 'password-needed', server: 'studio.local', account: 'sam' })
    expect(step()).toBe('sign-in-a5')
    expect(title()).toBe('Sign in to studio.local')
    const field = $<HTMLInputElement>('[data-sign-in-password]')!
    expect(field.type).toBe('password')
    expect(field.getAttribute('autocomplete')).toBe('current-password')
    expect(document.activeElement).toBe(field)
    expect(document.body.textContent).toContain("Used once to set up this computer. It isn't saved.")
    expect($<HTMLInputElement>('[data-sign-in-account]')!.value).toBe('sam')
    expect(button('Sign in').disabled).toBe(true)
    type(field, 'made-up-pass-4417')
    act(() => button('Sign in').click())
    expect(answers).toStrictEqual([{ kind: 'password', value: 'made-up-pass-4417' }])
    expect(field.value).toBe('')
  })

  it('T-I-23.4.25 A5: another account typed starts the attempt again for it, and the password answers its ask', async () => {
    await continueFrom()
    state({ state: 'password-needed', server: 'studio.local', account: 'sam' })
    type($<HTMLInputElement>('[data-sign-in-account]')!, 'admin')
    type($<HTMLInputElement>('[data-sign-in-password]')!, 'made-up-pass-1')
    await act(async () => { button('Sign in').click() })
    await flush()
    expect(api.serverSignInStart).toHaveBeenLastCalledWith({ user: 'admin', host: 'studio.local' }, 'add')
    expect(answers).toStrictEqual([{ kind: 'cancel' }])
    state({ state: 'password-needed', server: 'studio.local', account: 'admin' })
    expect(answers).toStrictEqual([{ kind: 'cancel' }, { kind: 'password', value: 'made-up-pass-1' }])
  })

  it('T-I-23.4.25 A7: the field empty with the failed line; tries used up: the field disabled and only Close', async () => {
    await continueFrom()
    state({ state: 'wrong-password', server: 'studio.local', account: 'sam' })
    expect(step()).toBe('sign-in-a7')
    const field = $<HTMLInputElement>('[data-sign-in-password]')!
    expect(field.value).toBe('')
    expect(field.className).toContain('border-status-failed')
    expect($('[data-sign-in-wrong]')!.textContent).toBe("That password wasn't accepted.")
    expect($('[data-sign-in-wrong]')!.className).toContain('text-status-failed')
    expect(footer()).toStrictEqual(['Sign in'])
    state({ state: 'tries-used-up', server: 'studio.local' })
    expect($('[data-sign-in-wrong]')!.textContent).toBe('Too many tries. Try again later.')
    expect($<HTMLInputElement>('[data-sign-in-password]')!.disabled).toBe(true)
    expect(footer()).toStrictEqual(['Close'])
    act(() => button('Close').click())
    // Close is Back: the attempt ends and A1 shows again with what was typed.
    expect(answers).toStrictEqual([{ kind: 'cancel' }])
    expect(step()).toBe('add-server-a1')
    expect($<HTMLInputElement>('[data-add-server-address]')!.value).toBe('studio.local')
  })

  it('T-I-23.4.25 A5Keys: its two lines and three buttons; Copy shows Copied for a moment; a key file asks its passphrase, then signs in with it', async () => {
    await continueFrom()
    state({ state: 'keys-only', server: 'studio.local' })
    expect(step()).toBe('sign-in-keys')
    expect(document.body.textContent).toContain("studio.local doesn't accept passwords.")
    expect(footer()).toStrictEqual(['Use a key file…', "Copy this computer's key", 'Try again'])
    act(() => button("Copy this computer's key").click())
    expect(answers).toStrictEqual([{ kind: 'copy-key' }])
    vi.useFakeTimers()
    state({ state: 'keys-only', server: 'studio.local', copied: true })
    expect(footer()).toContain('Copied')
    act(() => { vi.advanceTimersByTime(COPIED_HOLD_MS + 10) })
    expect(footer()).toContain("Copy this computer's key")
    vi.useRealTimers()
    await act(async () => { button('Use a key file…').click() })
    await flush()
    expect(step()).toBe('sign-in-passphrase')
    type($<HTMLInputElement>('#chooser-sign-in-passphrase')!, 'made-up-phrase')
    act(() => button('Sign in').click())
    expect(answers.at(-1)).toStrictEqual({ kind: 'key-file', path: '/Users/sam/.ssh/id_studio', passphrase: 'made-up-phrase' })
  })

  it('T-I-23.4.25 A6: the server\'s own question as the field\'s label; Continue sends the code', async () => {
    await continueFrom()
    state({ state: 'second-step-needed', server: 'studio.local', question: 'Verification code: ' })
    expect(step()).toBe('sign-in-a6')
    expect(document.body.textContent).toContain('studio.local asks:')
    expect($('label[for="chooser-sign-in-code"]')!.textContent).toBe('Verification code')
    type($<HTMLInputElement>('[data-sign-in-code]')!, '123456')
    act(() => button('Continue').click())
    expect(answers).toStrictEqual([{ kind: 'code', value: '123456' }])
  })

  it('T-I-23.4.25 A8: the spinner with its line, Sign in disabled; connected hands the record on', async () => {
    await continueFrom()
    state({ state: 'setting-up', server: 'studio.local' })
    expect(step()).toBe('sign-in-a8')
    expect(document.body.textContent).toContain('Setting up this computer on studio.local…')
    expect($('[data-setting-up]')!.getAttribute('class')).toContain('text-focus-blue')
    expect(button('Sign in').disabled).toBe(true)
    // Its primary is disabled: Back has the focus.
    expect(document.activeElement).toBe($('[data-chooser-back]'))
    state({ state: 'connected', server: 'studio.local', recordId: 'rec-studio' })
    expect(onConnected).toHaveBeenCalledWith('rec-studio')
  })

  it('T-I-23.4.25 the other failures: the connection\'s own words; CoOperate\'s two say what didn\'t happen; a network block has its setting\'s button', async () => {
    await continueFrom()
    state({ state: 'failed', server: 'studio.local', kind: 'cant-keep-key' })
    expect($('[data-connect-error]')!.textContent).toBe("This computer can't keep a key safely, so studio.local wasn't added.")
    state({ state: 'failed', server: 'studio.local', kind: 'cant-add-key' })
    expect($('[data-connect-error]')!.textContent).toBe("This computer's key couldn't be set up on studio.local, so it wasn't added.")
    state({ state: 'failed', server: 'studio.local', kind: 'no-answer' })
    expect($('[data-connect-error]')!.textContent).toBe("Can't reach studio.local.")
    state({ state: 'failed', server: 'studio.local', kind: 'network-blocked', networkBlock: { kind: 'local-network-blocked', platform: 'darwin' } })
    expect($('[data-connect-error]')!.getAttribute('data-connect-error')).toBe('localNetworkBlocked')
    expect($('[data-btn="open-local-network-settings"]')).not.toBeNull()
    expect(footer()).toStrictEqual(['Open Local Network Settings', 'Cancel', 'Try again'])
  })

  it('T-I-23.4.25 no step uses a technical word the person didn\'t type (AC7)', async () => {
    await continueFrom()
    const states: SignInState[] = [
      { state: 'confirm-fingerprint', server: 'studio.local', fingerprint: 'SHA256:abc', keyType: 'ssh-ed25519' },
      { state: 'identity-changed', server: 'studio.local' },
      { state: 'not-accepting', server: 'studio.local' },
      { state: 'password-needed', server: 'studio.local', account: 'sam' },
      { state: 'wrong-password', server: 'studio.local', account: 'sam' },
      { state: 'tries-used-up', server: 'studio.local' },
      { state: 'keys-only', server: 'studio.local' },
      { state: 'second-step-needed', server: 'studio.local', question: 'Verification code:' },
      { state: 'setting-up', server: 'studio.local' },
      { state: 'failed', server: 'studio.local', kind: 'cant-add-key' },
    ]
    for (const next of states) {
      state(next)
      expect(document.body.textContent).not.toMatch(TECHNICAL)
    }
  })

  it('T-I-23.4.25 Back on a later step ends the attempt and returns to A1 with what was typed; nothing is answered but cancel (AC6)', async () => {
    await continueFrom('studio.local:2222', 'sam')
    state({ state: 'password-needed', server: 'studio.local:2222', account: 'sam' })
    type($<HTMLInputElement>('[data-sign-in-password]')!, 'typed-not-sent')
    act(() => $('[data-chooser-back]')!.click())
    expect(answers).toStrictEqual([{ kind: 'cancel' }])
    expect(step()).toBe('add-server-a1')
    expect($<HTMLInputElement>('[data-add-server-address]')!.value).toBe('studio.local:2222')
    expect(onCancel).not.toHaveBeenCalled()
  })
})

describe('T-I-23.4.25 S2, Sign in again', () => {
  it('T-I-23.4.25 S2 asks nothing before Sign in again: no password field; Sign in again answers; Cancel leaves (REQ-030 AC4)', async () => {
    await draw({ purpose: 'sign-in-again', again: { start: { recordId: 'rec-studio' }, server: 'studio.local' } })
    expect(api.serverSignInStart).toHaveBeenCalledWith({ recordId: 'rec-studio' }, 'sign-in-again')
    state({ state: 'sign-in-refused', server: 'studio.local' })
    expect(step()).toBe('sign-in-again')
    expect(title()).toBe('Sign in again to studio.local')
    expect(document.body.textContent).toContain("studio.local didn't accept this computer's sign-in. It may have been removed on the server.")
    expect(document.querySelector('input')).toBeNull()
    expect(footer()).toStrictEqual(['Cancel', 'Sign in again'])
    act(() => button('Sign in again').click())
    expect(answers).toStrictEqual([{ kind: 'sign-in-again' }])
    state({ state: 'password-needed', server: 'studio.local', account: 'sam' })
    // The account is the saved server's own here.
    expect($<HTMLInputElement>('[data-sign-in-account]')!.readOnly).toBe(true)
    act(() => $('[data-chooser-back]')!.click())
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('T-I-23.4.25 asked where it was shown (the runtime card\'s Clear the saved identity): the attempt\'s own A3 is answered, not shown again', async () => {
    await draw({ purpose: 'sign-in-again', again: { start: { user: 'sam', host: 'studio.local' }, server: 'studio.local', asked: true } })
    state({ state: 'identity-changed', server: 'studio.local' })
    expect(answers).toStrictEqual([{ kind: 'clear-identity' }])
    expect(step()).toBe('add-server-checking')
    state({ state: 'confirm-fingerprint', server: 'studio.local', fingerprint: 'SHA256:new', keyType: 'ssh-ed25519' })
    expect(step()).toBe('add-server-a2')
  })
})
