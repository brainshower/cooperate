// Playwright global setup. The built-in runtime is installed into one temporary root
// for the whole run (INV-06: never the real home). Made here, once, before any worker
// starts, so every worker — a replacement after a failure included — inherits it
// through the environment and finds the runtime already unpacked. Removed at the end.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { makeTestTemp } from '../src/test/testTempFolder'

export default function runRuntimeRoot(): () => void {
  if (process.env.CATE_E2E_RUN_RUNTIME_ROOT) return () => {}
  const root = realpathSync(makeTestTemp('e2e-runtime-'))
  process.env.CATE_E2E_RUN_RUNTIME_ROOT = root
  return () => rmSync(root, { recursive: true, force: true })
}
