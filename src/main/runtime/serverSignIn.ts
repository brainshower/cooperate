// =============================================================================
// The connection steps (Remote Works Like Local REQ-012 to REQ-017; Spec §7.4).
// Adding a server, and signing in again to a saved one, run as one attempt: a
// sequence of states (src/shared/serverSignIn.ts) that the screens follow, and
// the person's answers, sent to the attempt by its id.
//
//   checking ──► confirm-fingerprint ──confirm──► checking          (REQ-013)
//            ──► identity-changed ──clear──► confirm-fingerprint     (INV-02)
//            ──► not-accepting / failed ──try again──► checking      (REQ-014)
//            ──► password-needed ──password──► checking ──► second-step-needed,
//                wrong-password, tries-used-up                       (REQ-015)
//            ──► keys-only ──key file / copy key / try again──►      (REQ-016)
//            ──► setting-up ──► connected                            (REQ-017)
//   sign in again: the saved key refused ──► sign-in-refused ──► password …
//   cancel, from any state ──► cancelled
//
// The order of the checks: this computer's key when it has one (a server that
// already has it needs nothing), then the person's own key or SSH agent (no
// password asked, REQ-015 AC1), then what the server's refusal says it takes: a
// password (or keyboard questions), or keys only. Setting up runs one sign-in
// that adds this computer's marked key, then signs in with that key alone; only
// then is the server saved (REQ-017 AC4).
//
// What runs SSH is injected (`SignInEffects`): serverSignInSsh.ts runs the real
// OpenSSH; tests drive the same machine with fakes, a stand-in SSH server or a
// throwaway sshd. A password, code or passphrase lives only in this attempt's
// memory while its sign-in run asks for it, and is dropped when that run ends
// (INV-01): never in a state, a log or a file.
// =============================================================================

import type { MessageRef } from '../../shared/i18n'
import {
  FINAL_SIGN_IN_STATES,
  type ServerSystem, type SignInAnswer, type SignInFailedKind, type SignInPurpose, type SignInState, type SignInTarget,
} from '../../shared/serverSignIn'
import type { NetworkBlock } from '../../shared/types'
import { keyFingerprint } from '../serve/authorizedComputers'
import type { AskpassQuestion } from './askpassRelay'

export type { SignInAnswer, SignInState, SignInTarget, SignInPurpose }

/** A server key, as OpenSSH writes it in a known-hosts line. */
export interface HostKey { type: string; blob: string }

/** What one SSH run found. */
export type RunOutcome =
  | { ok: true }
  | { ok: false; failure: 'host-unknown' | 'host-changed' }
  | { ok: false; failure: 'not-accepting' }
  /** The server refused the sign-in; `methods` are the ways it said it takes. */
  | { ok: false; failure: 'refused'; methods: string[] }
  | { ok: false; failure: 'failed'; kind: SignInFailedKind; error?: MessageRef; networkBlock?: NetworkBlock }

/** How the set-up run signs in. */
export type SignInWay =
  | { kind: 'own' }
  | { kind: 'computer-key' }
  | { kind: 'key-file'; path: string }
  | { kind: 'password' }

/** The set-up run's questions it can't answer itself, and when it got in. */
export interface RunQuestions {
  /** A question OpenSSH asked: the answer, or null to answer nothing. */
  ask(question: AskpassQuestion): Promise<string | null>
  /** The sign-in worked; the run now adds the key. */
  signedIn(): void
}

export type SetUpOutcome = { ok: true; system?: ServerSystem } | Exclude<RunOutcome, { ok: true }> | { ok: false; failure: 'cant-add-key' }

export interface SignInEffects {
  /** The account and address OpenSSH will use (the person's SSH config applied): `hostname` is
   *  the name its questions give the server (`HostName`), when known. */
  resolve(): Promise<{ account: string; hostname?: string }>
  /** A key can be kept here (`safeStorage`, REQ-017 AC8). */
  canKeepKey(): boolean
  /** This computer's key exists already. */
  hasComputerKey(): Promise<boolean>
  /** Make this computer's key if needed; its marked public line for this server (REQ-017 AC1, AC3). */
  markedLine(): Promise<string>
  /** Sign in without a question: this computer's key alone, or the person's own keys and agent. */
  probe(way: 'computer-key' | 'own'): Promise<RunOutcome>
  /** The key OpenSSH would check for this server, read without signing in (REQ-013 AC1). */
  scanHostKey(): Promise<{ ok: true; key: HostKey } | Exclude<RunOutcome, { ok: true }>>
  /** Save a confirmed key in CoOperate's known hosts (REQ-013 AC2); `forget` takes it out again. */
  trustHostKey(key: HostKey): Promise<void>
  forgetHostKey(key: HostKey): Promise<void>
  /** Remove the saved key of this host, from every known-hosts file it is in (REQ-013 AC5). */
  clearIdentity(): Promise<void>
  /** The one sign-in run: signs in `way` and adds this computer's marked line (REQ-017 AC2). */
  setUp(way: SignInWay, line: string, questions: RunQuestions, secrets: { passphrase?: string }): Promise<SetUpOutcome>
  /** Keep the server: its record, signing in with this computer's key. Its record id. */
  save(info: { account: string; system?: ServerSystem }): Promise<string>
  /** Put text on the clipboard (Copy this computer's key, REQ-016 AC3). */
  copy(text: string): void
  /** The server's system when this computer knows it (REQ-014 AC3). */
  knownSystem(): ServerSystem | undefined
  /** Stop every SSH process this attempt started. */
  stop(): void
}

/** The server as typed: `user@host`, with `:port` when it isn't 22. */
export function serverLabel(target: SignInTarget): string {
  const host = target.user ? `${target.user}@${target.host}` : target.host
  return target.port && target.port !== 22 ? `${host}:${target.port}` : host
}

/** What a server question is. */
export function questionKind(prompt: string): 'password' | 'passphrase' | 'other' {
  if (/passphrase/i.test(prompt)) return 'passphrase'
  if (/password/i.test(prompt)) return 'password'
  return 'other'
}

/**
 * Whether a question is the server's own: OpenSSH names the account it asks for
 * ("sam@home-mac.local's password: ", "(sam@home-mac.local) Password:"). A
 * question naming another account or host is another machine's, such as a
 * ProxyJump host's (GAP-005): the server's password is never its answer. A
 * question that names none is taken as the server's.
 */
export function questionIsServers(prompt: string, account: string, hostname: string | undefined): boolean {
  const named = /(?:^|\()([^\s@()']+)@([^\s()']+?)(?:'s\b|\))/.exec(prompt)
  if (!named || !hostname) return true
  const [, user, host] = named
  // OpenSSH cuts a long user at 30 characters and a host at 128.
  const same = (shown: string, full: string, cut: number) => shown === full || (shown.length === cut && full.startsWith(shown))
  return same(user, account, 30) && same(host.toLowerCase(), hostname.toLowerCase(), 128)
}

/** Whether the server takes a password or keyboard questions (else keys only). */
export function takesPassword(methods: readonly string[]): boolean {
  return methods.some(method => method === 'password' || method === 'keyboard-interactive')
}

class Cancelled extends Error {}

type Step =
  | { to: 'check' }
  | { to: 'fingerprint' }
  | { to: 'changed' }
  | { to: 'methods'; methods: string[] }
  | { to: 'password' }
  | { to: 'keys-only'; copied?: boolean }
  | { to: 'set-up'; way: SignInWay; password?: string; passphrase?: string }
  | { to: 'wait'; state: SignInState; then: Partial<Record<SignInAnswer['kind'], Step>> }
  | { to: 'done' }

type Waiting = { kinds: ReadonlyArray<SignInAnswer['kind']>; resolve(answer: SignInAnswer): void; reject(error: Error): void }

/**
 * One attempt. `start` runs it to its end (connected or cancelled); every state
 * goes to `onState`. `answer` sends the person's answer: taken only when the
 * attempt is waiting for that kind, ignored otherwise or once it has ended.
 */
export class SignInAttempt {
  private current: SignInState
  private waiting: Waiting | null = null
  private cancelled = false
  private ended = false
  /** Keys confirmed in this attempt: an added server cancelled leaves none behind (REQ-012 AC4). */
  private readonly trusted: HostKey[] = []
  private account = ''
  private hostname: string | undefined
  /** Clear was chosen at "identity changed": the old key goes once the new one is confirmed (REQ-012 AC4). */
  private clearing = false
  private readonly server: string

  constructor(
    readonly id: string,
    readonly target: SignInTarget,
    readonly purpose: SignInPurpose,
    private readonly effects: SignInEffects,
    private readonly onState: (state: SignInState) => void,
  ) {
    this.server = serverLabel(target)
    this.current = { state: 'checking', server: this.server }
  }

  get state(): SignInState {
    return this.current
  }

  get finished(): boolean {
    return this.ended
  }

  private emit(state: SignInState): void {
    this.current = state
    this.onState(state)
  }

  /** Send an answer. True when the attempt took it. */
  answer(answer: SignInAnswer): boolean {
    if (this.ended || FINAL_SIGN_IN_STATES.includes(this.current.state)) return false
    if (answer.kind === 'cancel') {
      this.cancel()
      return true
    }
    const waiting = this.waiting
    if (!waiting || !waiting.kinds.includes(answer.kind)) return false
    this.waiting = null
    waiting.resolve(answer)
    return true
  }

  /** End the attempt now: its SSH processes stop, and nothing of an added server stays. */
  cancel(): void {
    if (this.ended || this.cancelled) return
    this.cancelled = true
    this.effects.stop()
    const waiting = this.waiting
    this.waiting = null
    waiting?.reject(new Cancelled())
  }

  private wait(kinds: ReadonlyArray<SignInAnswer['kind']>): Promise<SignInAnswer> {
    if (this.cancelled) return Promise.reject(new Cancelled())
    return new Promise((resolve, reject) => { this.waiting = { kinds, resolve, reject } })
  }

  /** Throw once cancelled: after every await of an effect. */
  private live<T>(value: T): T {
    if (this.cancelled) throw new Cancelled()
    return value
  }

  async start(): Promise<SignInState> {
    let step: Step = { to: 'check' }
    while (step.to !== 'done') {
      try {
        step = await this.next(step)
      } catch (error) {
        if (error instanceof Cancelled || this.cancelled) {
          await this.undo()
          this.ended = true
          this.emit({ state: 'cancelled' })
          return this.current
        }
        // Anything unexpected: a failure the person can try again from.
        step = this.failed('other')
      }
    }
    this.ended = true
    return this.current
  }

  /** Cancelled: an added server leaves no known-hosts line of this attempt. */
  private async undo(): Promise<void> {
    if (this.purpose !== 'add') return
    for (const key of this.trusted.splice(0)) await this.effects.forgetHostKey(key).catch(() => {})
  }

  private async next(step: Step): Promise<Step> {
    switch (step.to) {
      case 'check': return this.check()
      case 'fingerprint': return this.fingerprint()
      case 'changed': return { to: 'wait', state: { state: 'identity-changed', server: this.server }, then: { 'clear-identity': { to: 'fingerprint' } } }
      case 'methods': return takesPassword(step.methods) ? { to: 'password' } : { to: 'keys-only' }
      case 'password': return this.password()
      case 'keys-only': return this.keysOnly(step.copied)
      case 'set-up': return this.setUp(step.way, step.password, step.passphrase)
      case 'wait': {
        const answer = await this.waitFor(step.state, Object.keys(step.then) as Array<SignInAnswer['kind']>)
        // Clear: the saved key goes only once the new one is confirmed, so a Cancel
        // before that leaves the known hosts as they were (REQ-012 AC4).
        if (answer.kind === 'clear-identity') this.clearing = true
        return step.then[answer.kind] ?? { to: 'check' }
      }
      case 'done': return step
    }
  }

  private async waitFor(state: SignInState, kinds: ReadonlyArray<SignInAnswer['kind']>): Promise<SignInAnswer> {
    this.emit(state)
    return this.wait(kinds)
  }

  /** A failed run's next step: a state to show and what answers it takes. */
  private onFailure(outcome: Exclude<RunOutcome, { ok: true }>): Step {
    switch (outcome.failure) {
      case 'host-unknown': return { to: 'fingerprint' }
      case 'host-changed': return { to: 'changed' }
      case 'not-accepting': {
        const system = this.effects.knownSystem()
        return { to: 'wait', state: { state: 'not-accepting', server: this.server, ...(system ? { system } : {}) }, then: { 'try-again': { to: 'check' } } }
      }
      case 'refused': return { to: 'methods', methods: outcome.methods }
      case 'failed': return this.failed(outcome.kind, outcome.error, outcome.networkBlock)
    }
  }

  private failed(kind: SignInFailedKind, error?: MessageRef, networkBlock?: NetworkBlock): Step {
    return {
      to: 'wait',
      state: { state: 'failed', server: this.server, kind, ...(error ? { error } : {}), ...(networkBlock ? { networkBlock } : {}) },
      then: { 'try-again': { to: 'check' } },
    }
  }

  private async check(): Promise<Step> {
    this.emit({ state: 'checking', server: this.server })
    // Nothing can be kept without safeStorage: stop before asking anything (REQ-017 AC8).
    if (!this.effects.canKeepKey()) return this.failed('cant-keep-key')
    const { account, hostname } = this.live(await this.effects.resolve())
    this.account = account
    this.hostname = hostname
    if (this.live(await this.effects.hasComputerKey())) {
      const saved = this.live(await this.effects.probe('computer-key'))
      if (saved.ok) return { to: 'set-up', way: { kind: 'computer-key' } }
      if (saved.failure !== 'refused') return this.onFailure(saved)
      // Signing in again: the saved key was refused there (REQ-017 AC6). Shown once, then the sign-in.
      if (this.purpose === 'sign-in-again') {
        await this.waitFor({ state: 'sign-in-refused', server: this.server }, ['sign-in-again'])
        this.emit({ state: 'checking', server: this.server })
      }
    }
    const own = this.live(await this.effects.probe('own'))
    if (own.ok) return { to: 'set-up', way: { kind: 'own' } }
    return this.onFailure(own)
  }

  private async fingerprint(): Promise<Step> {
    this.emit({ state: 'checking', server: this.server })
    const scanned = this.live(await this.effects.scanHostKey())
    if (!scanned.ok) return scanned.failure === 'host-unknown' ? this.failed('other') : this.onFailure(scanned)
    await this.waitFor({ state: 'confirm-fingerprint', server: this.server, fingerprint: keyFingerprint(scanned.key.blob), keyType: scanned.key.type }, ['confirm'])
    this.emit({ state: 'checking', server: this.server })
    if (this.clearing) {
      this.live(await this.effects.clearIdentity())
      this.clearing = false
    }
    this.live(await this.effects.trustHostKey(scanned.key))
    this.trusted.push(scanned.key)
    return { to: 'check' }
  }

  private async password(): Promise<Step> {
    const answer = await this.waitFor({ state: 'password-needed', server: this.server, account: this.account }, ['password'])
    return { to: 'set-up', way: { kind: 'password' }, password: answer.kind === 'password' ? answer.value : '' }
  }

  private async keysOnly(copied?: boolean): Promise<Step> {
    const answer = await this.waitFor({ state: 'keys-only', server: this.server, ...(copied ? { copied } : {}) }, ['key-file', 'copy-key', 'try-again'])
    if (answer.kind === 'copy-key') {
      try {
        this.effects.copy(this.live(await this.effects.markedLine()))
      } catch (error) {
        if (error instanceof Cancelled) throw error
        return this.failed('cant-keep-key')
      }
      return { to: 'keys-only', copied: true }
    }
    if (answer.kind === 'key-file') return { to: 'set-up', way: { kind: 'key-file', path: answer.path }, ...(answer.passphrase ? { passphrase: answer.passphrase } : {}) }
    return { to: 'check' }
  }

  /**
   * The one sign-in run, then the check with this computer's key alone. A
   * password given here is used by this run only and dropped when it ends.
   */
  private async setUp(way: SignInWay, password: string | undefined, passphrase: string | undefined): Promise<Step> {
    const asks = way.kind === 'password' || way.kind === 'key-file'
    this.emit({ state: asks ? 'checking' : 'setting-up', server: this.server })
    let line: string
    try {
      line = this.live(await this.effects.markedLine())
    } catch (error) {
      if (error instanceof Cancelled) throw error
      return this.failed('cant-keep-key')
    }
    let unused = password
    let passwordsGiven = 0
    let settingUp = !asks
    const questions: RunQuestions = {
      ask: async question => {
        const kind = questionKind(question.prompt)
        if (kind === 'passphrase') return null
        // Another machine's question (a ProxyJump host's) goes to the person in its own words.
        if (kind === 'password' && way.kind === 'password' && questionIsServers(question.prompt, this.account, this.hostname)) {
          if (unused !== undefined) {
            const value = unused
            unused = undefined
            passwordsGiven += 1
            return value
          }
          // Asked again: the last one was wrong (REQ-015 AC4).
          const again = await this.waitFor({ state: 'wrong-password', server: this.server, account: this.account }, ['password'])
          this.emit({ state: 'checking', server: this.server })
          passwordsGiven += 1
          return again.kind === 'password' ? again.value : null
        }
        // Any other question is the server's second step, in its own words (REQ-015 AC3).
        const code = await this.waitFor({ state: 'second-step-needed', server: this.server, question: question.prompt }, ['code'])
        this.emit({ state: 'checking', server: this.server })
        return code.kind === 'code' ? code.value : null
      },
      signedIn: () => {
        if (settingUp || this.cancelled) return
        settingUp = true
        this.emit({ state: 'setting-up', server: this.server })
      },
    }
    let outcome: SetUpOutcome
    try {
      outcome = this.live(await this.effects.setUp(way, line, questions, passphrase ? { passphrase } : {}))
    } finally {
      // INV-01: nothing typed outlives its run.
      unused = undefined
      password = undefined
      passphrase = undefined
    }
    if (!outcome.ok) {
      if (outcome.failure === 'cant-add-key') return this.failed('cant-add-key')
      if (way.kind === 'password' && passwordsGiven > 0 && outcome.failure === 'refused') {
        // The server stopped taking tries (REQ-015 AC4). A dropped connection is a failure to try again from.
        return { to: 'wait', state: { state: 'tries-used-up', server: this.server }, then: { 'try-again': { to: 'check' } } }
      }
      if (way.kind === 'key-file' && outcome.failure === 'refused') return { to: 'keys-only' }
      return this.onFailure(outcome)
    }
    if (!settingUp) this.emit({ state: 'setting-up', server: this.server })
    // Only a sign-in with this computer's key alone saves the server (REQ-017 AC4).
    const check = this.live(await this.effects.probe('computer-key'))
    if (!check.ok) return check.failure === 'refused' ? this.failed('cant-add-key') : this.onFailure(check)
    const recordId = this.live(await this.effects.save({ account: this.account, ...(outcome.system ? { system: outcome.system } : {}) }))
    this.trusted.splice(0)
    this.emit({ state: 'connected', server: this.server, recordId })
    return { to: 'done' }
  }
}

/** The state a saved server's failed connection shows (REQ-017 AC6, REQ-013 AC4), for its card; null for any other failure. */
export function signInStateOfFailure(error: unknown, server: string): SignInState | null {
  const code = (error as { code?: unknown } | null | undefined)?.code
  if (code === 'ssh-auth-failed') return { state: 'sign-in-refused', server }
  if (code === 'ssh-host-key') return { state: 'identity-changed', server }
  return null
}

/** Every attempt running in this process, by id (the screens' answers find theirs here). */
export class SignInAttempts {
  private readonly attempts = new Map<string, SignInAttempt>()
  private next = 1

  constructor(private readonly onState: (attemptId: string, state: SignInState) => void) {}

  /** Start an attempt; resolves to its id at once, while it runs. */
  start(target: SignInTarget, purpose: SignInPurpose, effects: SignInEffects): SignInAttempt {
    const id = `signin-${Date.now().toString(36)}-${this.next++}`
    const attempt = new SignInAttempt(id, target, purpose, effects, state => this.onState(id, state))
    this.attempts.set(id, attempt)
    void attempt.start().catch(() => {}).finally(() => { this.attempts.delete(id) })
    return attempt
  }

  /** An answer for an attempt; false when it has ended or isn't waiting for it (REQ-012 AC3). */
  answer(attemptId: string, answer: SignInAnswer): boolean {
    return this.attempts.get(attemptId)?.answer(answer) ?? false
  }

  cancelAll(): void {
    for (const attempt of this.attempts.values()) attempt.cancel()
  }
}
