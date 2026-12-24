// =============================================================================
// One connection-steps attempt, as the chooser's screens follow it (Remote Works
// Like Local REQ-012; Spec §7.4): main runs the attempt and sends each state with
// its id; this keeps the latest state of the attempt it started and sends the
// person's answers back by that id. Leaving the screens cancels it (REQ-012 AC4).
// "Checking" between two steps shows only after 300 ms, so a quick check doesn't
// flash (Build Spec C-42).
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import type { SignInAnswer, SignInPurpose, SignInStart, SignInState } from '../../shared/serverSignIn'

/** How long "Checking" waits before it replaces the step shown. */
export const CHECKING_SHOWS_AFTER_MS = 300

export interface SignInAttemptHandle {
  /** The state shown (a short "checking" keeps the step before it). */
  state: SignInState | null
  /** The attempt's own latest state. */
  latest: SignInState | null
  start(start: SignInStart, purpose: SignInPurpose): Promise<void>
  answer(answer: SignInAnswer): void
  /** End the attempt; nothing of it stays (REQ-012 AC4). */
  cancel(): void
}

export function useSignInAttempt(): SignInAttemptHandle {
  const [latest, setLatest] = useState<SignInState | null>(null)
  const [shown, setShown] = useState<SignInState | null>(null)
  const attemptRef = useRef<string | null>(null)
  /** States that arrived before the attempt's id did (main may send them first). */
  const early = useRef(new Map<string, SignInState>())

  useEffect(() => {
    const off = window.electronAPI.onServerSignInState(event => {
      if (event.attemptId === attemptRef.current) setLatest(event.state)
      else early.current.set(event.attemptId, event.state)
    })
    return () => {
      off()
      // Leaving the screens ends the attempt.
      const id = attemptRef.current
      attemptRef.current = null
      if (id) void window.electronAPI.serverSignInAnswer(id, { kind: 'cancel' }).catch(() => {})
    }
  }, [])

  // A short "checking" keeps the step before it on screen.
  useEffect(() => {
    if (latest?.state !== 'checking' || !shown || shown.state === 'checking') {
      setShown(latest)
      return
    }
    const timer = setTimeout(() => setShown(latest), CHECKING_SHOWS_AFTER_MS)
    return () => clearTimeout(timer)
    // `shown` is read, not followed: only a new state moves it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latest])

  const cancel = useCallback(() => {
    const id = attemptRef.current
    attemptRef.current = null
    setLatest(null)
    if (id) void window.electronAPI.serverSignInAnswer(id, { kind: 'cancel' }).catch(() => {})
  }, [])

  const start = useCallback(async (target: SignInStart, purpose: SignInPurpose) => {
    cancel()
    early.current.clear()
    const server = 'host' in target ? target.host : ''
    setLatest({ state: 'checking', server })
    const started = await window.electronAPI.serverSignInStart(target, purpose).catch(() => ({ ok: false as const }))
    if (!started.ok) {
      setLatest({ state: 'failed', server, kind: 'other' })
      return
    }
    attemptRef.current = started.attemptId
    const before = early.current.get(started.attemptId)
    early.current.clear()
    if (before) setLatest(before)
  }, [cancel])

  const answer = useCallback((next: SignInAnswer) => {
    const id = attemptRef.current
    if (id) void window.electronAPI.serverSignInAnswer(id, next).catch(() => {})
  }, [])

  return { state: shown, latest, start, answer, cancel }
}
