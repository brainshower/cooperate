// =============================================================================
// The sign-in steps (Build Spec C-43; Remote Works Like Local REQ-015 to REQ-017
// screens, REQ-029 AC2, AC3, REQ-030): A5 the password, A7 a wrong one (and tries
// used up), A5Keys a server that takes keys only (with the key file's passphrase),
// A6 the server's second question, A8 setting up, and S2 "Sign in again". The
// password is a normal password field, so password managers fill it; what is
// typed lives in this step only, and is dropped when it is sent or the step goes
// (INV-01). S2 never asks for a password before Sign in again (REQ-030 AC4).
// =============================================================================

import { useEffect, useRef, useState } from 'react'
import { CircleNotch } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { btn, inputCls } from '../ui/Modal'
import { ChooserStepFrame } from './ChooserStepFrame'

const labelCls = 'mb-[6px] block text-[12.5px] leading-[18px] text-muted'
const bodyCls = 'text-[14px] leading-[21px] text-secondary'
const lineCls = 'mt-[6px] text-[12.5px] leading-[18px]'
/** How long "Copied" stays on the button (as the shipped notice's short hold). */
export const COPIED_HOLD_MS = 1600

/** A5, A7 and tries used up: the account and the password, used once. */
export function PasswordStep({ server, account: initialAccount, accountEditable = true, wrong = false, triesUsedUp = false, onSignIn, onBack }: {
  server: string
  account: string
  /** Add a server: another account can be typed here (the attempt starts again for it). */
  accountEditable?: boolean
  /** A7: the last password wasn't accepted. */
  wrong?: boolean
  /** The server stopped taking tries: nothing to type, only Close. */
  triesUsedUp?: boolean
  onSignIn: (account: string, password: string) => void
  onBack: () => void
}) {
  const t = useT()
  const [account, setAccount] = useState(initialAccount)
  const [password, setPassword] = useState('')
  const passwordRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (!triesUsedUp) passwordRef.current?.focus() }, [wrong, triesUsedUp])
  // Nothing typed outlives the step (INV-01).
  useEffect(() => () => setPassword(''), [])
  const submit = () => {
    if (triesUsedUp || !password) return
    const value = password
    setPassword('')
    onSignIn(account.trim() || initialAccount, value)
  }
  const failedLine = wrong || triesUsedUp
  return (
    <ChooserStepFrame
      step={failedLine ? 'sign-in-a7' : 'sign-in-a5'}
      title={t('workspace:chooser.signIn.title', { server })}
      onBack={onBack}
      footer={triesUsedUp
        ? <button type="button" className={btn.primary} onClick={onBack}>{t('workspace:chooser.cantOpen.close')}</button>
        : <button type="button" data-chooser-sign-in className={btn.primary} disabled={!password} onClick={submit}>{t('workspace:chooser.signIn.signIn')}</button>}
    >
      <form className="contents" onSubmit={event => { event.preventDefault(); submit() }}>
        <div>
          <label htmlFor="chooser-sign-in-account" className={labelCls}>{t('workspace:chooser.addServerStep.account')}</label>
          <input id="chooser-sign-in-account" data-sign-in-account className={`${inputCls} w-full`} value={account} autoComplete="username" spellCheck={false} disabled={triesUsedUp} readOnly={!accountEditable} onChange={event => setAccount(event.target.value)} />
        </div>
        <div>
          <label htmlFor="chooser-sign-in-password" className={labelCls}>{t('workspace:chooser.signIn.password')}</label>
          <input
            ref={passwordRef}
            id="chooser-sign-in-password"
            data-sign-in-password
            type="password"
            autoComplete="current-password"
            className={`${inputCls} w-full ${failedLine ? '!border-status-failed' : ''}`}
            value={password}
            disabled={triesUsedUp}
            aria-invalid={failedLine}
            aria-describedby="chooser-sign-in-help"
            onChange={event => setPassword(event.target.value)}
          />
          {failedLine && (
            <p data-sign-in-wrong role="alert" className={`${lineCls} text-status-failed`}>
              {triesUsedUp ? t('workspace:chooser.signIn.tooManyTries') : t('workspace:chooser.signIn.wrong')}
            </p>
          )}
          <p id="chooser-sign-in-help" className={`${lineCls} text-muted`}>{t('workspace:chooser.signIn.help')}</p>
        </div>
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </ChooserStepFrame>
  )
}

/** A5Keys: the server takes keys only (REQ-016): a key file of the person's, this computer's
 *  key copied to add there another way, or Try again once it is. */
export function KeysOnlyStep({ server, copied, onKeyFile, onCopyKey, onTryAgain, onBack }: {
  server: string
  /** This computer's key was just put on the clipboard. */
  copied: boolean
  onKeyFile: () => void
  onCopyKey: () => void
  onTryAgain: () => void
  onBack: () => void
}) {
  const t = useT()
  const [showCopied, setShowCopied] = useState(copied)
  useEffect(() => {
    if (!copied) return
    setShowCopied(true)
    const timer = setTimeout(() => setShowCopied(false), COPIED_HOLD_MS)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <ChooserStepFrame
      step="sign-in-keys"
      title={t('workspace:chooser.signIn.title', { server })}
      onBack={onBack}
      footer={<>
        <button type="button" data-sign-in-key-file className={btn.secondary} onClick={onKeyFile}>{t('workspace:chooser.signIn.useKeyFile')}</button>
        <button type="button" data-sign-in-copy-key className={btn.secondary} onClick={onCopyKey}>{showCopied ? t('workspace:chooser.signIn.copied') : t('workspace:chooser.signIn.copyKey')}</button>
        <button type="button" data-chooser-try-again className={btn.primary} onClick={onTryAgain}>{t('workspace:chooser.failure.tryAgain')}</button>
      </>}
    >
      <p className="text-[14px] leading-[21px] text-primary">{t('workspace:chooser.signIn.keysOnly', { server })}</p>
      <p className={bodyCls}>{t('workspace:chooser.signIn.keysOnlyBody', { server })}</p>
    </ChooserStepFrame>
  )
}

/** A key file chosen: its passphrase, if it has one (used for this sign-in only). */
export function PassphraseStep({ server, onSignIn, onBack }: { server: string; onSignIn: (passphrase: string) => void; onBack: () => void }) {
  const t = useT()
  const [passphrase, setPassphrase] = useState('')
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  useEffect(() => () => setPassphrase(''), [])
  const submit = () => {
    const value = passphrase
    setPassphrase('')
    onSignIn(value)
  }
  return (
    <ChooserStepFrame
      step="sign-in-passphrase"
      title={t('workspace:chooser.signIn.title', { server })}
      onBack={onBack}
      footer={<button type="button" data-chooser-sign-in className={btn.primary} onClick={submit}>{t('workspace:chooser.signIn.signIn')}</button>}
    >
      <form className="contents" onSubmit={event => { event.preventDefault(); submit() }}>
        <div>
          <label htmlFor="chooser-sign-in-passphrase" className={labelCls}>{t('workspace:chooser.signIn.passphrase')}</label>
          <input ref={ref} id="chooser-sign-in-passphrase" type="password" autoComplete="off" className={`${inputCls} w-full`} value={passphrase} onChange={event => setPassphrase(event.target.value)} />
        </div>
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </ChooserStepFrame>
  )
}

/** A6: the server's own second question, as it asked it (REQ-015 AC3). */
export function SecondStepStep({ server, question, onAnswer, onBack }: { server: string; question: string; onAnswer: (code: string) => void; onBack: () => void }) {
  const t = useT()
  const [code, setCode] = useState('')
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { ref.current?.focus() }, [question])
  useEffect(() => () => setCode(''), [])
  const submit = () => {
    if (!code) return
    const value = code
    setCode('')
    onAnswer(value)
  }
  return (
    <ChooserStepFrame
      step="sign-in-a6"
      title={t('workspace:chooser.signIn.title', { server })}
      onBack={onBack}
      footer={<button type="button" data-chooser-continue className={btn.primary} disabled={!code} onClick={submit}>{t('workspace:chooser.addServerStep.continue')}</button>}
    >
      <p className={bodyCls}>{t('workspace:chooser.signIn.asks', { server })}</p>
      <form className="contents" onSubmit={event => { event.preventDefault(); submit() }}>
        <div>
          <label htmlFor="chooser-sign-in-code" className={labelCls}>{question.trim().replace(/:\s*$/, '')}</label>
          <input ref={ref} id="chooser-sign-in-code" data-sign-in-code autoComplete="one-time-code" className={`${inputCls} w-full`} value={code} onChange={event => setCode(event.target.value)} />
        </div>
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </ChooserStepFrame>
  )
}

/** A8: the sign-in's own wait while this computer's key is set up there (REQ-017). */
export function SettingUpStep({ server, onBack }: { server: string; onBack: () => void }) {
  const t = useT()
  return (
    <ChooserStepFrame
      step="sign-in-a8"
      title={t('workspace:chooser.signIn.title', { server })}
      onBack={onBack}
      footer={<button type="button" className={btn.primary} disabled>{t('workspace:chooser.signIn.signIn')}</button>}
    >
      <div role="status" className="flex h-[120px] items-center justify-center gap-[10px] text-[14px] text-secondary">
        <CircleNotch data-setting-up size={16} className="animate-spin text-focus-blue" />
        {t('workspace:chooser.signIn.settingUp', { server })}
      </div>
    </ChooserStepFrame>
  )
}

/** S2: this computer's key stopped working there. Nothing is asked until Sign in again (REQ-030 AC4). */
export function SignInAgainStep({ server, onSignInAgain, onBack }: { server: string; onSignInAgain: () => void; onBack: () => void }) {
  const t = useT()
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  return (
    <ChooserStepFrame
      step="sign-in-again"
      title={t('workspace:chooser.signInAgain.title', { server })}
      onBack={onBack}
      footer={<>
        <button type="button" className={btn.secondary} onClick={onBack}>{t('common:actions.cancel')}</button>
        <button ref={ref} type="button" data-chooser-sign-in-again className={btn.primary} onClick={onSignInAgain}>{t('workspace:chooser.signInAgain.button')}</button>
      </>}
    >
      <p className={bodyCls}>{t('workspace:chooser.signInAgain.body', { server })}</p>
    </ChooserStepFrame>
  )
}
