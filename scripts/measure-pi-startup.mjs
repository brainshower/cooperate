// Measure the installed Pi through the exact real-process test harness.
// Usage: node scripts/measure-pi-startup.mjs [path-to-baseline-checkout]
import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTestTemp } from './testTempFolder.mjs'

const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'))
const temp = makeTestTemp('pi-measure-')
try {
  const outfile = path.join(temp, 'measure.mjs')
  await build({
    stdin: { contents: `
      import { startPi } from './src/test/piHarness/harness'
      import { PiRpcClient } from './src/agent/main/piRpcClient'
      const original = PiRpcClient.prototype.start
      let started = 0
      PiRpcClient.prototype.start = function () { started = performance.now(); return original.call(this) }
      const samples = []
      for (let i = 0; i < 5; i++) {
        const pi = await startPi([])
        try { await pi.client.getState(); samples.push(Math.round(performance.now() - started)) }
        finally { await pi.stop() }
      }
      console.log(JSON.stringify({ arch: process.arch, node: process.version, samples, medianMs: [...samples].sort((a,b) => a-b)[2] }))
    `, resolveDir: root, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile,
  })
  execFileSync(process.execPath, [outfile], { cwd: root, stdio: 'inherit' })
} finally { await rm(temp, { recursive: true, force: true }) }
