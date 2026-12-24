import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'esbuild'
import { makeTestTemp } from './testTempFolder.mjs'

const root = path.resolve(import.meta.dirname, '..')
const tempDir = makeTestTemp('oauth-bundle-smoke-')
const bundlePath = path.join(tempDir, 'oauth-smoke.cjs')

function run(args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bundlePath, ...args], {
      cwd: tempDir,
      env: {
        PATH: process.env.PATH,
        HOME: tempDir,
        USERPROFILE: tempDir,
        PI_OAUTH_CALLBACK_HOST: '127.0.0.1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('OAuth smoke timed out after 30s')) }, 30_000)
    child.once('error', (error) => { clearTimeout(timeout); reject(error) })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
    child.once('exit', (code, signal) => { clearTimeout(timeout); resolve({ code, signal, stdout, stderr }) })
  })
}

try {
  await build({
    entryPoints: [path.join(root, 'src/test/oauthBundleSmokeEntry.ts')],
    outfile: bundlePath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    packages: 'bundle',
    logLevel: 'silent',
  })

  const bundledSource = await readFile(bundlePath, 'utf8')
  for (const marker of ['https://claude.ai/oauth/authorize', 'https://auth.openai.com', 'GitHub Enterprise URL/domain']) {
    assert.ok(bundledSource.includes(marker), `bundle omitted OAuth marker: ${marker}`)
  }

  const registered = await run()
  assert.equal(registered.code, 0, registered.stderr || registered.stdout)
  const report = JSON.parse(registered.stdout.trim())
  assert.equal(report.networkAttempts, 0)
  assert.deepEqual(report.results.map((result) => result.id), ['anthropic', 'openai-codex', 'github-copilot'])
  assert.ok(report.results.every((result) => result.interaction), JSON.stringify(report.results))

  const unregistered = await run(['--skip-registration'])
  assert.notEqual(unregistered.code, 0, 'unregistered bundled flow unexpectedly loaded')

  process.stdout.write(`OAuth local bundled smoke passed: ${report.results.map((result) => `${result.id} (${result.interaction})`).join(', ')}; network attempts: 0\n`)
  process.stdout.write('Signed packaged-app sign-in remains a manual acceptance check.\n')
} finally {
  await rm(tempDir, { recursive: true, force: true })
}
