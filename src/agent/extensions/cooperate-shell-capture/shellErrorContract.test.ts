// Test Plan: optimization-capture §4.2.3
import { expect, it, test } from "vitest"

import { tmpdir } from 'node:os'
import { createLocalBashOperations, VERSION } from '@earendil-works/pi-coding-agent'
import { shellErrorOutcome, SHELL_CAPTURE_PI_VERSION } from './index'

// shell-capture.ts tells a timeout and a cancellation apart only by the text of the
// error Pi's local shell backend throws. Pin both texts, and the Pi version they were
// read from, so a Pi upgrade fails here instead of silently recording 'execution-error'.
test("T-I-24.1.08 pins the abort, timeout and execution errors of Pi's shell backend", async () => {
  expect(VERSION).toBe('0.87.1')
  expect(VERSION).toBe(SHELL_CAPTURE_PI_VERSION)

  const local = createLocalBashOperations()
  const options = { onData: () => {}, env: { PATH: process.env.PATH ?? '' } }

  const cancelled = new AbortController()
  const running = local.exec('sleep 5', tmpdir(), { ...options, signal: cancelled.signal })
  setTimeout(() => cancelled.abort(), 100)
  const aborted = await running.then(() => undefined, (error: unknown) => error)
  expect(aborted).toBeInstanceOf(Error)
  expect((aborted as Error).message).toBe('aborted')
  expect(shellErrorOutcome(aborted)).toBe('aborted')

  const timedOut = await local.exec('sleep 5', tmpdir(), { ...options, timeout: 1 }).then(() => undefined, (error: unknown) => error)
  expect(timedOut).toBeInstanceOf(Error)
  expect((timedOut as Error).message).toBe('timeout:1')
  expect(shellErrorOutcome(timedOut)).toBe('timeout')

  // Anything else (here: a shell that cannot start) is an execution error, never a timeout or abort.
  const missingShell = createLocalBashOperations({ shellPath: '/nonexistent/spike-shell' })
  const failed = await missingShell.exec('true', tmpdir(), options).then(() => undefined, (error: unknown) => error)
  expect(failed).toBeInstanceOf(Error)
  expect(shellErrorOutcome(failed)).toBe('execution-error')
}, 15_000)
