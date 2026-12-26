import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, mkdir, writeFile, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { BRAND } from './brand.mjs'
import { makeTestTemp } from './testTempFolder.mjs'

// Run after pi:tarball. Exercise the pruned, staged SDK rather than node_modules.
const root = path.resolve(import.meta.dirname, '..')
const launcher = path.join(root, 'dist-runtime/stage/pi/dist/cooperate-launcher.mjs')
await access(launcher)
const home = await realpath(makeTestTemp('credential-smoke-'))
const agentDir = path.join(home, BRAND.pinned.projectDirName, BRAND.pinned.agentDirName)
await mkdir(agentDir, { recursive: true })
const token = randomBytes(32).toString('hex')
const credentials = {
  anthropic: { type: 'oauth', access: 'sk-ant-oat01-smoke', refresh: 'desktop-broker', expires: 4102444800000 },
  'openai-codex': { type: 'oauth', access: 'codex-smoke', refresh: 'desktop-broker', expires: 4102444800000, accountId: 'smoke' },
}
// T-I-909 A copied session must resume with the workspace chosen at launch.
const old = path.join(home, 'old')
const session = path.join(agentDir, 'sessions', '--old--', 'test.jsonl')
await mkdir(old)
await mkdir(path.dirname(session), { recursive: true })
await writeFile(session, JSON.stringify({ type: 'session', version: 3, id: 'copied', timestamp: new Date().toISOString(), cwd: old }) + '\n')
const child = spawn(process.execPath, [launcher, '--mode', 'rpc', '--session', session, '--no-extensions', '--no-context-files'], {
  cwd: home,
  env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1', [`${BRAND.pinned.envPrefix}AUTH_TOKEN`]: token, [`${BRAND.pinned.envPrefix}AUTH_VERSION`]: '1' },
  stdio: ['pipe', 'pipe', 'pipe'],
})
let stderr = ''
child.stderr.on('data', chunk => { stderr += chunk })
const waiters = new Map()
const exited = new Promise(resolve => child.once('exit', resolve))
createInterface({ input: child.stdout }).on('line', line => {
  const frame = JSON.parse(line)
  if (frame.type === 'cate_credentials') {
    assert.equal(frame.token, token)
    assert.equal(frame.version, 1)
    const data = frame.request.operation === 'list'
      ? Object.keys(credentials).map(providerId => ({ providerId, type: 'oauth' }))
      : credentials[frame.request.providerId]
    child.stdin.write(JSON.stringify({ type: 'cate_credentials_response', id: frame.id, success: true, data }) + '\n')
  } else if (frame.type === 'response') {
    waiters.get(frame.id)?.(frame)
  }
})
function command(type, args = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiters.delete(type); reject(new Error(`Packaged ${type} timed out: ${stderr}`)) }, 30_000)
    waiters.set(type, response => {
      clearTimeout(timer)
      waiters.delete(type)
      if (response.success) resolve(response.data)
      else reject(new Error(response.error))
    })
    child.stdin.write(JSON.stringify({ type, id: type, ...args }) + '\n')
  })
}
try {
  const state = await command('get_state')
  const location = await command('bash', { command: 'pwd', excludeFromContext: true })
  assert.equal(location.output.trim(), home)
  assert.equal(state.sessionFile, session)
  assert.equal(state.model.provider, 'anthropic')
  const { models } = await command('get_available_models')
  assert(models.some(model => model.provider === 'anthropic'))
  assert(models.some(model => model.provider === 'openai-codex'))
  await assert.rejects(access(path.join(agentDir, 'auth.json')), { code: 'ENOENT' })
  process.stdout.write('Packaged credential broker smoke passed (Anthropic + Codex; no workspace credential file).\n')
} finally {
  child.kill('SIGTERM')
  await exited
  await rm(home, { recursive: true, force: true })
}
