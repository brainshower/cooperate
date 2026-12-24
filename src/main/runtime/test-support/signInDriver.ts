// =============================================================================
// The connection steps' test driver (Remote Works Like Local REQ-012 AC5; Spec
// §7.4): runs one attempt with no screen, step by step. A test waits for the
// next state it expects, answers it, and so on to the end; every state seen is
// kept in order, so a test can also check what never showed.
//
// Test only: never imported by the app.
// =============================================================================

import { SignInAttempt, type SignInEffects } from '../serverSignIn'
import type { SignInAnswer, SignInPurpose, SignInState, SignInStateName, SignInTarget } from '../../../shared/serverSignIn'

export interface SignInDriver {
  attempt: SignInAttempt
  /** Every state so far, in order. */
  states: SignInState[]
  /** The attempt's end (its last state). */
  done: Promise<SignInState>
  /** The next state named `name` after the ones already taken; fails after `timeoutMs`. */
  next<N extends SignInStateName>(name: N, timeoutMs?: number): Promise<Extract<SignInState, { state: N }>>
  /** Send an answer: true when the attempt took it. */
  answer(answer: SignInAnswer): boolean
  /** The names of every state so far. */
  names(): SignInStateName[]
}

export function driveSignIn(target: SignInTarget, purpose: SignInPurpose, effects: SignInEffects, id = 'attempt-1'): SignInDriver {
  const states: SignInState[] = []
  const listeners = new Set<() => void>()
  let cursor = 0
  const attempt = new SignInAttempt(id, target, purpose, effects, state => {
    states.push(state)
    for (const listener of [...listeners]) listener()
  })
  const done = attempt.start()
  return {
    attempt,
    states,
    done,
    next(name, timeoutMs = 30_000) {
      return new Promise((resolve, reject) => {
        const look = () => {
          for (let index = cursor; index < states.length; index += 1) {
            if (states[index]!.state === name) {
              cursor = index + 1
              listeners.delete(look)
              clearTimeout(timer)
              resolve(states[index] as Extract<SignInState, { state: typeof name }>)
              return
            }
          }
        }
        const timer = setTimeout(() => {
          listeners.delete(look)
          const last = states[states.length - 1]
          const detail = last?.state === 'failed' ? ` (${JSON.stringify(last)})` : ''
          reject(new Error(`no "${name}" state; states so far: ${states.map(state => state.state).join(' → ')}${detail}`))
        }, timeoutMs)
        listeners.add(look)
        look()
      })
    },
    answer: answer => attempt.answer(answer),
    names: () => states.map(state => state.state),
  }
}
