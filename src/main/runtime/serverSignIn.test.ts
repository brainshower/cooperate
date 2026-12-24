// =============================================================================
// The connection steps (Remote Works Like Local REQ-012, REQ-015 AC6). Test Plan
// T-U-23.4.16, T-U-23.4.19:
// remote-works-like-local §4.3.1, §4.3.4
//
// T-U-23.4.16 drives the state machine of Spec §7.4 through the test driver
// (REQ-012 AC5) against a fake server: every transition, what each state carries
// (and that no secret is in any), answers to a finished attempt ignored, and
// Cancel at each waiting state stopping the SSH work and saving nothing.
// T-U-23.4.19 checks the real OpenSSH runs' arguments with a fake `ssh`: only the
// set-up run passes questions to the person; every other run is key-only.
// =============================================================================

import { EventEmitter } from 'node:events'
import { connect } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcessWithoutNullStreams, spawn as nodeSpawn } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { questionIsServers, questionKind, serverLabel, signInStateOfFailure, SignInAttempts, takesPassword, type HostKey, type RunOutcome, type SetUpOutcome, type SignInEffects, type SignInWay, type RunQuestions } from './serverSignIn'
import { promptNamesKey, sshSignInEffects } from './serverSignInSsh'
import { driveSignIn } from './test-support/signInDriver'
import { keyFingerprint } from '../serve/authorizedComputers'
import { ENV_NAMES } from '../../shared/processEnvNames'
import type { SignInState, SignInStateName } from '../../shared/serverSignIn'

const PASSWORD = 'made-up-password-7Qx'
const CODE = '246810'
const SERVER_KEY: HostKey = { type: 'ssh-ed25519', blob: 'AAAAC3NzaC1lZDI1NTE5AAAAIGZha2UtaG9zdC1rZXktZm9yLWEtdGVzdC0xMjM0NQ==' }
const target = { user: 'sam', host: 'home-mac.local' }

interface FakeServer {
  reach: 'ok' | 'not-accepting' | 'unresolved'
  identity: 'known' | 'unknown' | 'changed'
  ownKeyWorks: boolean
  hasComputerKey: boolean
  computerKeyThere: boolean
  methods: string[]
  secondStep?: string
  maxTries: number
  canKeepKey: boolean
  system?: 'darwin' | 'linux'
  cantAddKey?: boolean
  /** The connection drops after the password is given (a reset, a timeout). */
  dropsAfterPassword?: boolean
  /** A ProxyJump host asks its own password first, through the same run. */
  jumpHost?: string
}

/** A fake server and this computer, as the SignInEffects see them. */
function fakeEffects(over: Partial<FakeServer> = {}) {
  const server: FakeServer = { reach: 'ok', identity: 'known', ownKeyWorks: false, hasComputerKey: false, computerKeyThere: false, methods: ['publickey', 'password'], maxTries: 3, canKeepKey: true, ...over }
  const calls: string[] = []
  const trusted: HostKey[] = []
  const copied: string[] = []
  const jumpAnswers: Array<string | null> = []
  const saved: Array<{ account: string; system?: string }> = []
  let running = 0
  let stops = 0
  const reachFailure = (): Exclude<RunOutcome, { ok: true }> | null => {
    if (server.reach === 'not-accepting') return { ok: false, failure: 'not-accepting' }
    if (server.reach === 'unresolved') return { ok: false, failure: 'failed', kind: 'unresolved', error: { key: 'workspace:runtime.errors.ssh.unresolved' } }
    if (server.identity === 'unknown') return { ok: false, failure: 'host-unknown' }
    if (server.identity === 'changed') return { ok: false, failure: 'host-changed' }
    return null
  }
  const effects: SignInEffects = {
    resolve: async () => ({ account: target.user, hostname: target.host }),
    canKeepKey: () => server.canKeepKey,
    hasComputerKey: async () => server.hasComputerKey,
    markedLine: async () => { server.hasComputerKey = true; return 'ssh-ed25519 AAAAthis-computer cooperate: Sam’s laptop, added 2026-12-14' },
    probe: async way => {
      calls.push(`probe ${way}`)
      const failure = reachFailure()
      if (failure) return failure
      const works = way === 'own' ? server.ownKeyWorks : server.computerKeyThere
      return works ? { ok: true } : { ok: false, failure: 'refused', methods: server.methods }
    },
    scanHostKey: async () => {
      calls.push('scan')
      if (server.reach !== 'ok') return reachFailure()!
      return { ok: true, key: SERVER_KEY }
    },
    trustHostKey: async key => { calls.push('trust'); trusted.push(key); server.identity = 'known' },
    forgetHostKey: async key => { calls.push('forget host key'); trusted.splice(trusted.indexOf(key), 1) },
    clearIdentity: async () => { calls.push('clear'); server.identity = 'unknown' },
    setUp: async (way: SignInWay, _line: string, questions: RunQuestions, secrets): Promise<SetUpOutcome> => {
      calls.push(`set up ${way.kind}`)
      running += 1
      try {
        const failure = reachFailure()
        if (failure) return failure
        if (way.kind === 'password') {
          if (server.jumpHost) jumpAnswers.push(await questions.ask({ prompt: `sam@${server.jumpHost}'s password: `, kind: '' }))
          let tries = 0
          for (;;) {
            const answer = await questions.ask({ prompt: `${target.user}@${target.host}'s password: `, kind: '' })
            if (server.dropsAfterPassword) return { ok: false, failure: 'failed', kind: 'no-answer' }
            if (answer === PASSWORD) break
            tries += 1
            // As OpenSSH: out of tries, "Permission denied" (refused).
            if (tries >= server.maxTries) return { ok: false, failure: 'refused', methods: server.methods }
          }
          if (server.secondStep) {
            const code = await questions.ask({ prompt: server.secondStep, kind: '' })
            if (code !== CODE) return { ok: false, failure: 'refused', methods: [] }
          }
        }
        if (way.kind === 'key-file' && secrets.passphrase !== 'key-file-passphrase') return { ok: false, failure: 'refused', methods: ['publickey'] }
        questions.signedIn()
        if (server.cantAddKey) return { ok: false, failure: 'cant-add-key' }
        server.computerKeyThere = true
        return { ok: true, ...(server.system ? { system: server.system } : {}) }
      } finally {
        running -= 1
      }
    },
    save: async info => { calls.push('save'); saved.push(info); return 'sam@home-mac.local:22' },
    copy: text => { copied.push(text) },
    knownSystem: () => server.system,
    stop: () => { stops += 1 },
  }
  return { effects, server, calls, trusted, copied, saved, jumpAnswers, stops: () => stops, running: () => running }
}

/** What each state may carry: its name, the server, and its own fields; never a secret. */
const ALLOWED: Record<SignInStateName, string[]> = {
  'checking': ['state', 'server'],
  'confirm-fingerprint': ['state', 'server', 'fingerprint', 'keyType'],
  'identity-changed': ['state', 'server'],
  'not-accepting': ['state', 'server', 'system'],
  'failed': ['state', 'server', 'kind', 'error', 'networkBlock'],
  'password-needed': ['state', 'server', 'account'],
  'second-step-needed': ['state', 'server', 'question'],
  'wrong-password': ['state', 'server', 'account'],
  'tries-used-up': ['state', 'server'],
  'keys-only': ['state', 'server', 'copied'],
  'setting-up': ['state', 'server'],
  'connected': ['state', 'server', 'recordId'],
  'sign-in-refused': ['state', 'server'],
  'cancelled': ['state'],
}

function expectCleanStates(states: SignInState[]): void {
  for (const state of states) {
    for (const field of Object.keys(state)) expect(ALLOWED[state.state], `${state.state} carries ${field}`).toContain(field)
    const text = JSON.stringify(state)
    for (const secret of [PASSWORD, CODE, 'key-file-passphrase', 'wrong-one']) expect(text).not.toContain(secret)
  }
}

describe('T-U-23.4.16 the connection steps, state by state (Spec §7.4)', () => {
  it('a new server: the fingerprint before any password; confirm, password, set up, connected; nothing secret in any state', async () => {
    const fake = fakeEffects({ identity: 'unknown' })
    const drive = driveSignIn(target, 'add', fake.effects)
    const confirm = await drive.next('confirm-fingerprint')
    expect(confirm).toStrictEqual({ state: 'confirm-fingerprint', server: 'sam@home-mac.local', fingerprint: keyFingerprint(SERVER_KEY.blob), keyType: 'ssh-ed25519' })
    expect(drive.names()).not.toContain('password-needed')
    expect(drive.answer({ kind: 'confirm' })).toBe(true)
    await expect(drive.next('password-needed')).resolves.toStrictEqual({ state: 'password-needed', server: 'sam@home-mac.local', account: 'sam' })
    expect(drive.answer({ kind: 'password', value: PASSWORD })).toBe(true)
    await drive.next('setting-up')
    await expect(drive.next('connected')).resolves.toStrictEqual({ state: 'connected', server: 'sam@home-mac.local', recordId: 'sam@home-mac.local:22' })
    await drive.done
    expect(fake.trusted).toStrictEqual([SERVER_KEY])
    expect(fake.saved).toHaveLength(1)
    // Only a sign-in with this computer's key alone saves the server (REQ-017 AC4).
    expect(fake.calls.slice(-2)).toStrictEqual(['probe computer-key', 'save'])
    expectCleanStates(drive.states)
  })

  it('a known server whose person\'s own key works: no fingerprint, no password; straight to set-up (REQ-013 AC3, REQ-015 AC1)', async () => {
    const fake = fakeEffects({ ownKeyWorks: true })
    const drive = driveSignIn(target, 'add', fake.effects)
    await drive.next('connected')
    expect(drive.names()).toStrictEqual(['checking', 'setting-up', 'connected'])
    expect(fake.calls).toContain('set up own')
  })

  it('this computer\'s key already there: connected with nothing asked (REQ-016 AC4, REQ-017 AC5)', async () => {
    const fake = fakeEffects({ hasComputerKey: true, computerKeyThere: true })
    const drive = driveSignIn(target, 'add', fake.effects)
    await drive.next('connected')
    expect(drive.names()).toStrictEqual(['checking', 'setting-up', 'connected'])
    expect(fake.calls[0]).toBe('probe computer-key')
  })

  it('identity changed: stops; Clear takes the saved key away and starts again at the fingerprint (REQ-013 AC4, AC5)', async () => {
    const fake = fakeEffects({ identity: 'changed', ownKeyWorks: true })
    const drive = driveSignIn(target, 'add', fake.effects)
    await expect(drive.next('identity-changed')).resolves.toStrictEqual({ state: 'identity-changed', server: 'sam@home-mac.local' })
    expect(drive.answer({ kind: 'confirm' })).toBe(false)
    expect(drive.answer({ kind: 'password', value: PASSWORD })).toBe(false)
    expect(fake.calls).not.toContain('set up own')
    expect(drive.answer({ kind: 'clear-identity' })).toBe(true)
    await drive.next('confirm-fingerprint')
    // The saved key goes only once the new one is confirmed (REQ-012 AC4, GAP-011).
    expect(fake.calls).not.toContain('clear')
    drive.answer({ kind: 'confirm' })
    await drive.next('connected')
    expect(fake.calls.indexOf('clear')).toBeGreaterThan(-1)
    expect(fake.calls.indexOf('clear')).toBeLessThan(fake.calls.indexOf('trust'))
  })

  it('signing in again: identity changed, Clear, then Cancel at the new fingerprint leaves the saved identity as it was (REQ-012 AC4, GAP-011)', async () => {
    const fake = fakeEffects({ identity: 'changed', hasComputerKey: true, computerKeyThere: true })
    const drive = driveSignIn(target, 'sign-in-again', fake.effects)
    await drive.next('identity-changed')
    expect(drive.answer({ kind: 'clear-identity' })).toBe(true)
    await drive.next('confirm-fingerprint')
    expect(drive.answer({ kind: 'cancel' })).toBe(true)
    await expect(drive.done).resolves.toStrictEqual({ state: 'cancelled' })
    expect(fake.calls).not.toContain('clear')
    expect(fake.calls).not.toContain('trust')
    expect(fake.server.identity).toBe('changed')
  })

  it('not accepting connections: the server\'s system when known; Try again starts again from the check (REQ-014 AC3, AC4)', async () => {
    const fake = fakeEffects({ reach: 'not-accepting', system: 'linux', ownKeyWorks: true })
    const drive = driveSignIn(target, 'add', fake.effects)
    await expect(drive.next('not-accepting')).resolves.toStrictEqual({ state: 'not-accepting', server: 'sam@home-mac.local', system: 'linux' })
    fake.server.reach = 'ok'
    drive.answer({ kind: 'try-again' })
    await drive.next('connected')
    const unknown = driveSignIn(target, 'add', fakeEffects({ reach: 'not-accepting' }).effects)
    await expect(unknown.next('not-accepting')).resolves.toStrictEqual({ state: 'not-accepting', server: 'sam@home-mac.local' })
    unknown.answer({ kind: 'cancel' })
  })

  it('other failures keep their kind and today\'s message; Try again checks again', async () => {
    const fake = fakeEffects({ reach: 'unresolved', ownKeyWorks: true })
    const drive = driveSignIn({ user: 'sam', host: 'home-mac.local', port: 2222 }, 'add', fake.effects)
    await expect(drive.next('failed')).resolves.toStrictEqual({ state: 'failed', server: 'sam@home-mac.local:2222', kind: 'unresolved', error: { key: 'workspace:runtime.errors.ssh.unresolved' } })
    fake.server.reach = 'ok'
    drive.answer({ kind: 'try-again' })
    await drive.next('connected')
  })

  it('a second step: the server\'s own question, then connected (REQ-015 AC3)', async () => {
    const fake = fakeEffects({ secondStep: 'Verification code: ' })
    const drive = driveSignIn(target, 'add', fake.effects)
    await drive.next('password-needed')
    drive.answer({ kind: 'password', value: PASSWORD })
    await expect(drive.next('second-step-needed')).resolves.toStrictEqual({ state: 'second-step-needed', server: 'sam@home-mac.local', question: 'Verification code: ' })
    expect(drive.answer({ kind: 'password', value: PASSWORD })).toBe(false)
    drive.answer({ kind: 'code', value: CODE })
    await drive.next('connected')
    expectCleanStates(drive.states)
  })

  it('a connection dropped after the password is a failure with Try again, not "tries used up" (REQ-015 failure modes, GAP-012)', async () => {
    const fake = fakeEffects({ dropsAfterPassword: true })
    const drive = driveSignIn(target, 'add', fake.effects)
    await drive.next('password-needed')
    drive.answer({ kind: 'password', value: PASSWORD })
    await expect(drive.next('failed')).resolves.toMatchObject({ state: 'failed', kind: 'no-answer' })
    expect(drive.states.map(state => state.state)).not.toContain('tries-used-up')
    expect(fake.saved).toStrictEqual([])
    fake.server.dropsAfterPassword = false
    drive.answer({ kind: 'try-again' })
    await drive.next('password-needed')
    drive.answer({ kind: 'password', value: PASSWORD })
    await drive.next('connected')
  })

  it('through a ProxyJump host: its password question goes to the person in its own words, and the server\'s password is never its answer (REQ-015 AC6, INV-01, GAP-005)', async () => {
    const fake = fakeEffects({ jumpHost: 'gateway.example' })
    const drive = driveSignIn(target, 'add', fake.effects)
    await drive.next('password-needed')
    drive.answer({ kind: 'password', value: PASSWORD })
    await expect(drive.next('second-step-needed')).resolves.toStrictEqual({ state: 'second-step-needed', server: 'sam@home-mac.local', question: 'sam@gateway.example\'s password: ' })
    drive.answer({ kind: 'code', value: 'gateway-answer' })
    await drive.next('connected')
    expect(fake.jumpAnswers).toStrictEqual(['gateway-answer'])
    expect(fake.jumpAnswers).not.toContain(PASSWORD)
  })

  it('a wrong password: try again; when the server stops taking tries, "tries used up" (REQ-015 AC4)', async () => {
    const fake = fakeEffects({ maxTries: 2 })
    const drive = driveSignIn(target, 'add', fake.effects)
    await drive.next('password-needed')
    drive.answer({ kind: 'password', value: 'wrong-one' })
    await expect(drive.next('wrong-password')).resolves.toStrictEqual({ state: 'wrong-password', server: 'sam@home-mac.local', account: 'sam' })
    drive.answer({ kind: 'password', value: 'wrong-one' })
    await expect(drive.next('tries-used-up')).resolves.toStrictEqual({ state: 'tries-used-up', server: 'sam@home-mac.local' })
    expect(fake.saved).toStrictEqual([])
    // Try again: a fresh sign-in, the right password this time.
    drive.answer({ kind: 'try-again' })
    await drive.next('password-needed')
    drive.answer({ kind: 'password', value: PASSWORD })
    await drive.next('connected')
    expectCleanStates(drive.states)
  })

  it('keys only: Copy puts the marked line on the clipboard; added there, Try again connects; a key file signs in and this computer\'s key is added (REQ-016)', async () => {
    const fake = fakeEffects({ methods: ['publickey'] })
    const drive = driveSignIn(target, 'add', fake.effects)
    await expect(drive.next('keys-only')).resolves.toStrictEqual({ state: 'keys-only', server: 'sam@home-mac.local' })
    drive.answer({ kind: 'copy-key' })
    await expect(drive.next('keys-only')).resolves.toStrictEqual({ state: 'keys-only', server: 'sam@home-mac.local', copied: true })
    expect(fake.copied).toStrictEqual(['ssh-ed25519 AAAAthis-computer cooperate: Sam’s laptop, added 2026-12-14'])
    fake.server.computerKeyThere = true
    drive.answer({ kind: 'try-again' })
    await drive.next('connected')

    const withFile = fakeEffects({ methods: ['publickey'] })
    const second = driveSignIn(target, 'add', withFile.effects)
    await second.next('keys-only')
    second.answer({ kind: 'key-file', path: '/home/sam/.ssh/work_key', passphrase: 'wrong-one' })
    await second.next('keys-only')
    second.answer({ kind: 'key-file', path: '/home/sam/.ssh/work_key', passphrase: 'key-file-passphrase' })
    await second.next('connected')
    expect(withFile.calls).toContain('set up key-file')
    expect(withFile.server.computerKeyThere).toBe(true)
    expectCleanStates(second.states)
  })

  it('signing in again: the saved key refused shows "sign-in refused"; Sign in again asks the password (REQ-017 AC6)', async () => {
    const fake = fakeEffects({ hasComputerKey: true, computerKeyThere: false })
    const drive = driveSignIn(target, 'sign-in-again', fake.effects)
    await expect(drive.next('sign-in-refused')).resolves.toStrictEqual({ state: 'sign-in-refused', server: 'sam@home-mac.local' })
    expect(drive.names()).not.toContain('password-needed')
    drive.answer({ kind: 'sign-in-again' })
    await drive.next('password-needed')
    drive.answer({ kind: 'password', value: PASSWORD })
    await drive.next('connected')
  })

  it('no safeStorage: stops with "can\'t keep a key" before asking anything, and saves nothing (REQ-017 AC8)', async () => {
    const fake = fakeEffects({ canKeepKey: false, identity: 'unknown' })
    const drive = driveSignIn(target, 'add', fake.effects)
    await expect(drive.next('failed')).resolves.toStrictEqual({ state: 'failed', server: 'sam@home-mac.local', kind: 'cant-keep-key' })
    expect(drive.names()).not.toContain('confirm-fingerprint')
    expect(fake.calls).toStrictEqual([])
    drive.answer({ kind: 'cancel' })
    await drive.done
    expect(fake.saved).toStrictEqual([])
  })

  it('the key can\'t be added there: a failure, nothing saved', async () => {
    const fake = fakeEffects({ ownKeyWorks: true, cantAddKey: true })
    const drive = driveSignIn(target, 'add', fake.effects)
    await expect(drive.next('failed')).resolves.toMatchObject({ kind: 'cant-add-key' })
    expect(fake.saved).toStrictEqual([])
    drive.answer({ kind: 'cancel' })
  })

  it('an answer to a finished attempt, or of a kind the state doesn\'t take, is ignored (REQ-012 AC3)', async () => {
    const fake = fakeEffects({ ownKeyWorks: true })
    const sent: Array<[string, SignInState]> = []
    const attempts = new SignInAttempts((id, state) => sent.push([id, state]))
    const attempt = attempts.start(target, 'add', fake.effects)
    await vi.waitFor(() => expect(sent.at(-1)?.[1].state).toBe('connected'))
    expect(sent.every(([id]) => id === attempt.id)).toBe(true)
    expect(attempts.answer(attempt.id, { kind: 'confirm' })).toBe(false)
    expect(attempts.answer(attempt.id, { kind: 'cancel' })).toBe(false)
    expect(attempts.answer('no-such-attempt', { kind: 'cancel' })).toBe(false)
    expect(sent.at(-1)?.[1].state).toBe('connected')
  })

  // Cancel at each state that waits for the person: the attempt ends, its SSH
  // work stops, nothing is saved, and an added server's confirmed key goes.
  const waiting: Array<{ state: SignInStateName; server: Partial<FakeServer>; before?: Array<Parameters<ReturnType<typeof driveSignIn>['answer']>[0] & { after: SignInStateName }> }> = [
    { state: 'confirm-fingerprint', server: { identity: 'unknown' } },
    { state: 'identity-changed', server: { identity: 'changed' } },
    { state: 'not-accepting', server: { reach: 'not-accepting' } },
    { state: 'failed', server: { reach: 'unresolved' } },
    { state: 'password-needed', server: { identity: 'unknown' }, before: [{ kind: 'confirm', after: 'confirm-fingerprint' }] },
    { state: 'second-step-needed', server: { secondStep: 'Code: ' }, before: [{ kind: 'password', value: PASSWORD, after: 'password-needed' }] },
    { state: 'wrong-password', server: {}, before: [{ kind: 'password', value: 'wrong-one', after: 'password-needed' }] },
    { state: 'tries-used-up', server: { maxTries: 1 }, before: [{ kind: 'password', value: 'wrong-one', after: 'password-needed' }] },
    { state: 'keys-only', server: { methods: ['publickey'] } },
    { state: 'sign-in-refused', server: { hasComputerKey: true } },
  ]
  for (const { state, server, before } of waiting) {
    it(`Cancel at "${state}" ends the attempt, stops its SSH work and saves nothing (REQ-012 AC4)`, async () => {
      const fake = fakeEffects(server)
      const drive = driveSignIn(target, state === 'sign-in-refused' ? 'sign-in-again' : 'add', fake.effects)
      for (const step of before ?? []) {
        await drive.next(step.after)
        const { after: _after, ...answer } = step
        drive.answer(answer)
      }
      await drive.next(state)
      expect(drive.answer({ kind: 'cancel' })).toBe(true)
      await expect(drive.done).resolves.toStrictEqual({ state: 'cancelled' })
      expect(fake.stops()).toBeGreaterThan(0)
      expect(fake.saved).toStrictEqual([])
      expect(fake.trusted).toStrictEqual([])
      expect(drive.answer({ kind: 'try-again' })).toBe(false)
      await vi.waitFor(() => expect(fake.running()).toBe(0))
    })
  }
})

describe('the connection steps\' small rules', () => {
  it('the server as typed; questions sorted; the ways the server takes', () => {
    expect(serverLabel({ user: 'sam', host: 'home-mac.local' })).toBe('sam@home-mac.local')
    expect(serverLabel({ user: '', host: 'studio', port: 2200 })).toBe('studio:2200')
    expect(questionKind("sam@home-mac.local's password: ")).toBe('password')
    expect(questionKind('(sam@home-mac.local) Password:')).toBe('password')
    expect(questionKind("Enter passphrase for key '/x/cooperate_ed25519': ")).toBe('passphrase')
    expect(questionKind('(sam@home-mac.local) Verification code: ')).toBe('other')
    expect(takesPassword(['publickey', 'password'])).toBe(true)
    expect(takesPassword(['publickey', 'keyboard-interactive'])).toBe(true)
    expect(takesPassword(['publickey'])).toBe(false)
  })

  it('a password question is the server\'s only when it names the server\'s account and host, or names none (GAP-005)', () => {
    expect(questionIsServers('sam@home-mac.local\'s password: ', 'sam', 'home-mac.local')).toBe(true)
    expect(questionIsServers('(sam@home-mac.local) Password:', 'sam', 'home-mac.local')).toBe(true)
    expect(questionIsServers('(sam@Home-Mac.local) Password:', 'sam', 'home-mac.local')).toBe(true)
    expect(questionIsServers('Password:', 'sam', 'home-mac.local')).toBe(true)
    expect(questionIsServers('sam@gateway\'s password: ', 'sam', 'home-mac.local')).toBe(false)
    expect(questionIsServers('(jo@home-mac.local) Password:', 'sam', 'home-mac.local')).toBe(false)
    // OpenSSH cuts a long host at 128 characters.
    const long = `${'h'.repeat(140)}.example`
    expect(questionIsServers(`sam@${long.slice(0, 128)}'s password: `, 'sam', long)).toBe(true)
  })

  it('T-U-23.4.19 a passphrase question is for this computer\'s key only when it names its path, also when OpenSSH cuts a long path at 100 characters', () => {
    const short = '/Users/sam/Library/Application Support/CoOperate/ssh/cooperate_ed25519'
    expect(promptNamesKey(`Enter passphrase for key '${short}': `, short)).toBe(true)
    expect(promptNamesKey("Enter passphrase for key '/Users/sam/.ssh/id_ed25519': ", short)).toBe(false)
    expect(promptNamesKey(`Enter passphrase for key '${short.slice(0, 40)}': `, short)).toBe(false)
    const long = `/Users/${'a-very-long-account-name-'.repeat(3)}/Library/Application Support/CoOperate/ssh/cooperate_ed25519`
    expect(promptNamesKey(`Enter passphrase for key '${long.slice(0, 100)}': `, long)).toBe(true)
    expect(promptNamesKey(`Enter passphrase for key '${long.slice(0, 99)}': `, long)).toBe(false)
    expect(promptNamesKey('(sam@home-mac.local) Password:', short)).toBe(false)
  })

  it('a saved server\'s refused sign-in is "sign-in refused", a changed identity "identity changed"; others are not states', () => {
    expect(signInStateOfFailure({ code: 'ssh-auth-failed' }, 'sam@home-mac.local')).toStrictEqual({ state: 'sign-in-refused', server: 'sam@home-mac.local' })
    expect(signInStateOfFailure({ code: 'ssh-host-key' }, 'sam@home-mac.local')).toStrictEqual({ state: 'identity-changed', server: 'sam@home-mac.local' })
    expect(signInStateOfFailure({ code: 'ssh-no-answer' }, 'sam@home-mac.local')).toBeNull()
  })
})

// -----------------------------------------------------------------------------
// T-U-23.4.19: the real runs' arguments, with a fake `ssh` that records each run
// and, for a run with the askpass relay, asks the relay what OpenSSH would.
// -----------------------------------------------------------------------------

class FakePipe extends EventEmitter { write = vi.fn(); end = vi.fn() }
class FakeChild extends EventEmitter {
  stdin = new FakePipe()
  stdout = new FakePipe()
  stderr = new FakePipe()
  kill = vi.fn()
}

interface Run { args: string[]; env: NodeJS.ProcessEnv; answers: Array<string | null> }

/** Ask the relay a question as the askpass helper does; its answer (null: none). */
function askRelay(socketPath: string, prompt: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath)
    let text = ''
    socket.on('connect', () => socket.write(`${JSON.stringify({ prompt, kind: '' })}\n`))
    socket.on('data', chunk => { text += chunk.toString() })
    socket.on('end', () => resolve((JSON.parse(text.trim()) as { answer: string | null }).answer))
    socket.on('error', reject)
  })
}

let dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  dirs = []
})

describe('T-U-23.4.19 only the sign-in run answers questions (REQ-015 AC6)', () => {
  it('the checks and the host key read are key-only; this computer\'s key gets only its own passphrase; the password run alone passes questions on', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'sign-in-args-'))
    dirs.push(dataDir)
    const runs: Run[] = []
    const keyPath = join(dataDir, 'ssh', 'cooperate_ed25519')
    // What each run asks through the relay, when it has one.
    const prompts = ["sam@home-mac.local's password: ", `Enter passphrase for key '${keyPath}': `, "Enter passphrase for key '/home/sam/.ssh/id_ed25519': "]
    const fakeSpawn = ((_binary: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
      const child = new FakeChild()
      const run: Run = { args, env: options.env, answers: [] }
      runs.push(run)
      void (async () => {
        await Promise.resolve() // as a real process: its output comes after spawn returns
        const socket = options.env[ENV_NAMES.SSH_ASKPASS_RELAY]
        if (socket) for (const prompt of prompts) run.answers.push(await askRelay(socket, prompt))
        if (args[0] === '-G') child.stdout.emit('data', Buffer.from('user sam\nhostname home-mac.local\nport 22\nuserknownhostsfile /home/sam/.ssh/known_hosts\n'))
        const command = args.at(-1) ?? ''
        if (command.startsWith('sh -c')) child.stdout.emit('data', Buffer.from('COOPERATE_SIGNED_IN\nCOOPERATE_KEY_ADDED\nCOOPERATE_SYSTEM Darwin\n'))
        child.emit('close', 0)
      })()
      return child as unknown as ChildProcessWithoutNullStreams
    }) as unknown as typeof nodeSpawn
    const effects = sshSignInEffects({
      target, dataDir, env: { PATH: '/usr/bin:/bin', SSH_AUTH_SOCK: '/tmp/agent.sock' },
      safeStorage: { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: data => data.toString() },
      computerName: async () => 'Sam’s laptop', save: async () => 'record', copy: () => {}, spawn: fakeSpawn,
    })
    const asked: string[] = []
    const questions: RunQuestions = { ask: async question => { asked.push(question.prompt); return PASSWORD }, signedIn: () => {} }

    await effects.resolve()
    await effects.probe('own')
    await effects.markedLine() // makes this computer's key (real ssh-keygen, in the test's folder)
    await effects.probe('computer-key')
    await effects.scanHostKey()
    await effects.setUp({ kind: 'own' }, 'ssh-ed25519 AAAA cooperate: x, added 2026-12-14', questions, {})
    await effects.setUp({ kind: 'password' }, 'ssh-ed25519 AAAA cooperate: x, added 2026-12-14', questions, {})

    const [config, own, computer, scan, setUpOwn, setUpPassword] = runs
    const hasOption = (run: Run, option: string) => run.args.some((arg, index) => run.args[index - 1] === '-o' && arg === option)
    // Every run that asks nothing: batch mode, no relay.
    for (const run of [own!, scan!, setUpOwn!]) {
      expect(hasOption(run, 'BatchMode=yes'), run.args.join(' ')).toBe(true)
      expect(run.env.SSH_ASKPASS).toBeUndefined()
      expect(run.answers).toStrictEqual([])
    }
    // This computer's key: key-only, and the relay answers only that key's passphrase.
    expect(hasOption(computer!, 'PreferredAuthentications=publickey')).toBe(true)
    expect(hasOption(computer!, 'IdentitiesOnly=yes')).toBe(true)
    expect(computer!.args).toContain(keyPath)
    expect(computer!.answers[0]).toBeNull()
    expect(computer!.answers[1]).toStrictEqual(expect.any(String))
    expect(computer!.answers[2]).toBeNull()
    // The one sign-in run: its questions go to the person (and a key passphrase never does).
    expect(hasOption(setUpPassword!, 'PreferredAuthentications=keyboard-interactive,password')).toBe(true)
    expect(setUpPassword!.answers).toStrictEqual([PASSWORD, null, null])
    expect(asked).toStrictEqual(["sam@home-mac.local's password: "])
    // Nothing secret in any argument or environment (INV-01), and no run shares a connection.
    for (const run of runs.slice(1)) {
      expect(run.args.join(' ')).not.toContain(PASSWORD)
      expect(Object.values(run.env).join(' ')).not.toContain(PASSWORD)
      expect(hasOption(run, 'ControlPath=none')).toBe(true)
      expect(hasOption(run, 'StrictHostKeyChecking=yes') || run === scan).toBe(true)
    }
    expect(config!.args[0]).toBe('-G')
  }, 30_000)
})
