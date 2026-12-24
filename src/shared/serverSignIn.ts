// =============================================================================
// The connection steps' states and answers, shared by main and the screens
// (Remote Works Like Local REQ-012; Spec §7.4). Main runs one attempt per Add a
// server or Sign in again, and sends each state as an event with its attempt
// id; a screen only shows the state and sends the person's answer back, keyed
// by the same id. A state carries what its screen shows and nothing secret: no
// password, code or passphrase ever travels in a state (INV-01).
// =============================================================================

import type { MessageRef } from './i18n'
import type { NetworkBlock } from './types'

/** What an attempt is for: adding a server, or signing in again to a saved one. */
export type SignInPurpose = 'add' | 'sign-in-again'

/** The server as the person gave it. `user` '' lets their SSH config decide. */
export interface SignInTarget {
  user: string
  host: string
  port?: number
}

/** The server's system, when known (an earlier sign-in, or its hello). */
export type ServerSystem = 'darwin' | 'linux'

export type SignInFailedKind =
  /** The address doesn't resolve. */
  | 'unresolved'
  /** Nothing answers at all (asleep, off, out of reach). */
  | 'no-answer'
  /** macOS keeps CoOperate off the local network. */
  | 'network-blocked'
  /** This computer can't keep a key safely (`safeStorage` unavailable, REQ-017 AC8). */
  | 'cant-keep-key'
  /** This computer's key couldn't be added or didn't work on the server (REQ-017 failure modes). */
  | 'cant-add-key'
  | 'other'

export type SignInState =
  | { state: 'checking'; server: string }
  | { state: 'confirm-fingerprint'; server: string; fingerprint: string; keyType: string }
  | { state: 'identity-changed'; server: string }
  /** Instructions for `system`, or for both when it isn't known (REQ-014 AC3). */
  | { state: 'not-accepting'; server: string; system?: ServerSystem }
  | { state: 'failed'; server: string; kind: SignInFailedKind; error?: MessageRef; networkBlock?: NetworkBlock }
  | { state: 'password-needed'; server: string; account: string }
  /** The server's own question, as it asked it. */
  | { state: 'second-step-needed'; server: string; question: string }
  | { state: 'wrong-password'; server: string; account: string }
  | { state: 'tries-used-up'; server: string }
  /** `copied`: this computer's key was just put on the clipboard. */
  | { state: 'keys-only'; server: string; copied?: boolean }
  | { state: 'setting-up'; server: string }
  | { state: 'connected'; server: string; recordId: string }
  | { state: 'sign-in-refused'; server: string }
  | { state: 'cancelled' }

export type SignInStateName = SignInState['state']

export type SignInAnswer =
  | { kind: 'confirm' }
  | { kind: 'clear-identity' }
  | { kind: 'password'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'key-file'; path: string; passphrase?: string }
  | { kind: 'copy-key' }
  | { kind: 'try-again' }
  | { kind: 'sign-in-again' }
  | { kind: 'cancel' }

/** The event main sends for each new state of an attempt. */
export interface SignInStateEvent {
  attemptId: string
  state: SignInState
}

/** States that end an attempt: no answer is taken after them. */
export const FINAL_SIGN_IN_STATES: readonly SignInStateName[] = ['connected', 'cancelled']

/** What a saved server's failed connection asks of the person (REQ-030): its
 *  key was refused (Sign in again, S2), or its identity changed (A3). */
export type SignInNeeded = 'refused' | 'identity-changed'

/** The SSH failure code of a refused sign-in or a changed identity (sshTransport.ts). */
export function signInNeededOf(error: unknown): SignInNeeded | null {
  const code = (error as { code?: unknown } | null | undefined)?.code
  if (code === 'ssh-auth-failed') return 'refused'
  if (code === 'ssh-host-key') return 'identity-changed'
  return null
}

/** What Sign in again or Add a server starts from: the server as typed, or a saved
 *  server's record (its account and first address). */
export type SignInStart = SignInTarget | { recordId: string }

/**
 * E2E only (CATE_E2E=1): the made-up server a test copy's Add a server and Sign in
 * again meet, in place of OpenSSH (Test Plan §2.4). The real connection steps run
 * against it; only what SSH would find is scripted. A server this copy has a
 * record of is known (no fingerprint) and its key signs in, unless said otherwise.
 */
export interface E2eSignInScript {
  /** What answers at the address. Default: the server. `network-blocked`: macOS
   *  blocks this computer from the home network (the failure step's own form). */
  reach?: 'ok' | 'not-accepting' | 'no-answer' | 'unresolved' | 'network-blocked'
  /** Reaching the address takes this long, in ms ("Checking"). */
  reachMs?: number
  /** Its identity: new (A2), changed since it was saved (A3), or known. Default:
   *  known when this copy has a record of it, else new. */
  identity?: 'new' | 'changed' | 'known'
  /** This computer's key there: it signs in, or the server refuses it (S2). Default: it
   *  signs in once a record exists. */
  computerKey?: 'works' | 'refused'
  /** What the server takes when no key works. Default: a password. */
  methods?: 'password' | 'keys-only'
  /** The password the server takes (a made-up one). */
  password?: string
  /** The server's second question (A6), and the answer it takes. */
  secondStep?: { question: string; answer: string }
  /** Wrong passwords before it stops taking tries (A7). Default 3. */
  maxTries?: number
  /** Setting up takes this long (A8), in ms. */
  setUpMs?: number
}

/** Forget's answer (REQ-018, REQ-031). `unreachable`: asked to forget only a server
 *  that answers, it didn't, and nothing changed (the second confirm, F3, follows).
 *  `keyStillOnServer`: forgotten here, and this computer's key is still there. */
/** A server's open workspaces, to be closed in every window (REQ-018 AC5): by
 *  their runtime ids, or by the server's identity. */
export interface ServerWorkspacesClose {
  runtimeIds: string[]
  serverId?: string
}

export interface ForgetServerResult {
  forgotten: boolean
  keyStillOnServer: boolean
  unreachable?: boolean
}
