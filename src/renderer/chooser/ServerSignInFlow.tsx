// =============================================================================
// One run of the connection steps as chooser steps (Build Spec C-42, C-43; Remote
// Works Like Local REQ-029, REQ-030): Add a server starts at A1, the address;
// signing in again starts the attempt straight away. Each state main sends is
// shown as its step; the person's answers go back to the attempt. Back on A1
// (or on any step when signing in again) leaves the steps; Back on a later step
// of Add a server ends that attempt and returns to A1 with what was typed.
// =============================================================================

import { useEffect, useRef, useState } from 'react'
import { useT } from '../i18n'
import type { SignInPurpose, SignInStart, SignInState, SignInTarget } from '../../shared/serverSignIn'
import { useSignInAttempt } from './useSignInAttempt'
import {
  AddServerAddress, CheckingStep, FailedStep, FingerprintStep, IdentityChangedStep, NotAcceptingStep, typedServer,
  type AddressFields,
} from './AddServerSteps'
import { KeysOnlyStep, PassphraseStep, PasswordStep, SecondStepStep, SettingUpStep, SignInAgainStep } from './SignInSteps'

export interface ServerSignInFlowProps {
  purpose: SignInPurpose
  /** Signing in again: the saved server, and how it is named (B.4 rule 2). */
  again?: {
    start: SignInStart
    server: string
    /** The person already chose Sign in again (or Clear the saved identity) where the failure
     *  was shown, so the attempt's own S2 or A3 isn't shown a second time. */
    asked?: boolean
  }
  /** A1's fields when it opens (a server's address typed earlier). */
  initial?: AddressFields
  onConnected: (recordId: string) => void
  onCancel: () => void
}

export function ServerSignInFlow({ purpose, again, initial, onConnected, onCancel }: ServerSignInFlowProps) {
  const t = useT()
  const attempt = useSignInAttempt()
  const [fields, setFields] = useState<AddressFields>(initial ?? { address: '', account: '' })
  const [target, setTarget] = useState<SignInTarget | null>(null)
  /** A key file chosen on A5Keys: its passphrase is asked next. */
  const [keyFile, setKeyFile] = useState<string | null>(null)
  /** A password typed with a changed account: sent once the restarted attempt asks (never kept beyond it). */
  const pendingPassword = useRef<string | null>(null)
  const autoAnswered = useRef(false)
  const doneRef = useRef(false)

  // Signing in again starts at once: nothing is asked before the attempt does (REQ-030 AC4).
  useEffect(() => {
    if (purpose === 'sign-in-again' && again) void attempt.start(again.start, 'sign-in-again')
    return () => { pendingPassword.current = null }
    // Started once per flow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const latest = attempt.latest
  useEffect(() => {
    if (!latest) return
    if (latest.state === 'connected' && !doneRef.current) {
      doneRef.current = true
      onConnected(latest.recordId)
    } else if (latest.state === 'cancelled') {
      back()
    } else if (again?.asked && !autoAnswered.current && (latest.state === 'sign-in-refused' || latest.state === 'identity-changed')) {
      // Asked where the failure was shown: answered here once.
      autoAnswered.current = true
      attempt.answer({ kind: latest.state === 'sign-in-refused' ? 'sign-in-again' : 'clear-identity' })
    } else if (latest.state === 'password-needed' && pendingPassword.current !== null) {
      const value = pendingPassword.current
      pendingPassword.current = null
      attempt.answer({ kind: 'password', value })
    }
    // Follows the attempt's states only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latest])

  const server = again?.server ?? (target ? typedServer(target) : '')
  const title = purpose === 'add' ? t('workspace:chooser.addServerStep.title') : t('workspace:chooser.signInAgain.title', { server })

  function back(): void {
    attempt.cancel()
    pendingPassword.current = null
    setKeyFile(null)
    if (purpose === 'add' && target) setTarget(null)
    else onCancel()
  }

  const startAdd = (next: SignInTarget) => {
    setTarget(next)
    void attempt.start(next, 'add')
  }

  if (purpose === 'add' && !target) {
    return <AddServerAddress initial={fields} onContinue={(typed, next) => { setFields(typed); startAdd(next) }} onBack={onCancel} />
  }

  const state: SignInState | null = attempt.state
  if (keyFile && state?.state === 'keys-only') {
    return (
      <PassphraseStep
        server={server}
        onSignIn={passphrase => {
          const path = keyFile
          setKeyFile(null)
          attempt.answer({ kind: 'key-file', path, ...(passphrase ? { passphrase } : {}) })
        }}
        onBack={() => setKeyFile(null)}
      />
    )
  }
  // An S2 or A3 already answered where it was shown: the wait goes on until the next step.
  const answeredHere = again?.asked && (state?.state === 'sign-in-refused' || state?.state === 'identity-changed') && autoAnswered.current
  if (!state || state.state === 'checking' || state.state === 'connected' || state.state === 'cancelled' || answeredHere) {
    return <CheckingStep title={title} server={server} onBack={back} />
  }
  switch (state.state) {
    case 'confirm-fingerprint':
      return <FingerprintStep title={title} server={server} fingerprint={state.fingerprint} onConfirm={() => attempt.answer({ kind: 'confirm' })} onBack={back} />
    case 'identity-changed':
      return <IdentityChangedStep server={server} onClear={() => attempt.answer({ kind: 'clear-identity' })} onClose={back} />
    case 'not-accepting':
      return <NotAcceptingStep title={title} server={server} system={state.system} onTryAgain={() => attempt.answer({ kind: 'try-again' })} onBack={back} />
    case 'failed':
      return <FailedStep title={title} server={server} kind={state.kind} error={state.error} networkBlock={state.networkBlock} onTryAgain={() => attempt.answer({ kind: 'try-again' })} onBack={back} />
    case 'password-needed':
    case 'wrong-password':
    case 'tries-used-up': {
      const account = state.state === 'tries-used-up' ? (target?.user ?? '') : state.account
      return (
        <PasswordStep
          key={state.state}
          server={server}
          account={account}
          accountEditable={purpose === 'add'}
          wrong={state.state === 'wrong-password'}
          triesUsedUp={state.state === 'tries-used-up'}
          onSignIn={(typedAccount, password) => {
            if (purpose === 'add' && target && typedAccount !== account) {
              // Another account: the attempt starts again for it, and this password answers its ask.
              pendingPassword.current = password
              setFields(current => ({ ...current, account: typedAccount }))
              startAdd({ ...target, user: typedAccount })
              return
            }
            attempt.answer({ kind: 'password', value: password })
          }}
          onBack={back}
        />
      )
    }
    case 'second-step-needed':
      return <SecondStepStep server={server} question={state.question} onAnswer={code => attempt.answer({ kind: 'code', value: code })} onBack={back} />
    case 'keys-only':
      return (
        <KeysOnlyStep
          server={server}
          copied={!!state.copied}
          onKeyFile={() => { void window.electronAPI.runtimePickSshKey().then(path => { if (path) setKeyFile(path) }).catch(() => {}) }}
          onCopyKey={() => attempt.answer({ kind: 'copy-key' })}
          onTryAgain={() => attempt.answer({ kind: 'try-again' })}
          onBack={back}
        />
      )
    case 'setting-up':
      return <SettingUpStep server={server} onBack={back} />
    case 'sign-in-refused':
      return <SignInAgainStep server={server} onSignInAgain={() => attempt.answer({ kind: 'sign-in-again' })} onBack={back} />
  }
}
