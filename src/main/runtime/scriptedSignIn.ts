// =============================================================================
// E2E only (CATE_E2E=1): the made-up server a test copy's Add a server and Sign
// in again meet (Remote Works Like Local Test Plan §2.4). A test copy never runs
// OpenSSH against a real account (INV-08), so its connection steps run the real
// state machine (serverSignIn.ts) over these effects: what SSH would find (the
// fingerprint, the password, a second step, keys only, a refused key, a changed
// identity) comes from the script the spec set (RUNTIME_E2E_FAULT `signInScript`),
// and a server signed in to is saved as a real record, which the chooser then
// reaches through the E2E loopback (no SSH). The real steps are proven against
// the stand-in server and a throwaway sshd (serverSignIn.standin.test.ts,
// serverSignIn.itest.ts).
// =============================================================================

import type { E2eSignInScript, ServerSystem, SignInTarget } from '../../shared/serverSignIn'
import type { HostKey, RunOutcome, SetUpOutcome, SignInEffects } from './serverSignIn'
import type { ServerRecord } from './serverRecords'
import { markedKeyLine } from '../serve/authorizedComputers'

let script: E2eSignInScript | null = null

/** The made-up server the next attempts meet (null: none; the steps can't start). */
export function setSignInScript(next: E2eSignInScript | null): void {
  script = next ? { ...next } : null
}

export function signInScript(): E2eSignInScript | null {
  return script
}

/** A made-up host key: what the fingerprint step shows. */
const FAKE_HOST_KEY: HostKey = { type: 'ssh-ed25519', blob: 'AAAAC3NzaC1lZDI1NTE5AAAAIG1hZGUtdXAtaG9zdC1rZXktb2YtdGhlLWUyZS1zZXJ2ZXI=' }
/** This computer's made-up public line, marked as the real one is. */
const FAKE_LINE = markedKeyLine('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIG1hZGUtdXAta2V5LW9mLXRoaXMtdGVzdC1jb3B5LTA=', 'Test Computer', new Date('2026-12-15T12:00:00Z'))

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export function scriptedSignInEffects(deps: {
  target: SignInTarget
  record: ServerRecord | undefined
  save(info: { account: string; system?: ServerSystem }): Promise<string>
}): SignInEffects {
  const at = script ?? {}
  const known = !!deps.record
  let identity: 'new' | 'changed' | 'known' = at.identity ?? (known ? 'known' : 'new')
  let keyThere = known && at.computerKey !== 'refused'
  const account = deps.target.user || deps.record?.user || 'e2e'
  const methods = at.methods === 'keys-only' ? ['publickey'] : ['publickey', 'password']
  const reach = (): Exclude<RunOutcome, { ok: true }> | null => {
    switch (at.reach) {
      case 'not-accepting': return { ok: false, failure: 'not-accepting' }
      case 'no-answer': return { ok: false, failure: 'failed', kind: 'no-answer', error: { key: 'workspace:runtime.errors.ssh.failed', params: { target: deps.target.host, detail: '' } } }
      case 'unresolved': return { ok: false, failure: 'failed', kind: 'unresolved', error: { key: 'workspace:runtime.errors.ssh.unresolved', params: { target: deps.target.host, detail: '' } } }
      case 'network-blocked': return { ok: false, failure: 'failed', kind: 'network-blocked', networkBlock: { kind: 'local-network-blocked', platform: 'darwin' } }
      default: break
    }
    if (identity === 'new') return { ok: false, failure: 'host-unknown' }
    if (identity === 'changed') return { ok: false, failure: 'host-changed' }
    return null
  }
  return {
    resolve: async () => ({ account, hostname: deps.target.host }),
    canKeepKey: () => true,
    hasComputerKey: async () => known,
    markedLine: async () => FAKE_LINE,
    probe: async way => {
      if (at.reachMs) await wait(at.reachMs)
      return reach() ?? (way === 'computer-key' && keyThere ? { ok: true } : { ok: false, failure: 'refused', methods })
    },
    scanHostKey: async () => {
      if (at.reachMs) await wait(at.reachMs)
      const failure = at.reach && at.reach !== 'ok' ? reach() : null
      return failure ?? { ok: true, key: FAKE_HOST_KEY }
    },
    trustHostKey: async () => { identity = 'known' },
    forgetHostKey: async () => {},
    clearIdentity: async () => { identity = 'new' },
    setUp: async (way, _line, questions): Promise<SetUpOutcome> => {
      const failure = reach()
      if (failure) return failure
      if (way.kind === 'password') {
        let tries = 0
        for (;;) {
          const answer = await questions.ask({ prompt: `${account}@${deps.target.host}'s password: `, kind: '' })
          if (answer !== null && answer === at.password) break
          tries += 1
          if (tries >= (at.maxTries ?? 3)) return { ok: false, failure: 'refused', methods }
        }
        if (at.secondStep) {
          const code = await questions.ask({ prompt: at.secondStep.question, kind: '' })
          if (code !== at.secondStep.answer) return { ok: false, failure: 'refused', methods: [] }
        }
      }
      questions.signedIn()
      if (at.setUpMs) await wait(at.setUpMs)
      keyThere = true
      return { ok: true }
    },
    save: info => deps.save(info),
    // A test copy never writes to the person's clipboard.
    copy: () => {},
    knownSystem: () => deps.record?.system,
    stop: () => {},
  }
}
