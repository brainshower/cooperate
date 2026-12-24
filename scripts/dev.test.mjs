import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { PassThrough } from 'node:stream'
import { createSessionLog, launchDev, pruneSessions } from './dev.mjs'
import { makeTestTemp } from './testTempFolder.mjs'

const roots = []
const children = []
const launcher = new URL('./dev.mjs', import.meta.url).href
function temp() {
  const root = makeTestTemp('dev-log-')
  roots.push(root)
  return root
}
afterEach(() => {
  for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})
function records(file) {
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}
function run(code, args = []) {
  const root = temp()
  const script = `
    import { launchDev, createSessionLog } from ${JSON.stringify(launcher)};
    const result = await launchDev({command: process.execPath,
      args: ['-e', ${JSON.stringify(code)}, '--', ...process.argv.slice(1)],
      log: createSessionLog({root: process.env.TEST_LOG_ROOT})});
    if (result.signal && process.platform !== 'win32') process.kill(process.pid, result.signal);
    else process.exitCode = result.code;
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, '--', ...args], {
    env: { ...process.env, TEST_LOG_ROOT: root, DEV_FIXTURE_ENV: 'preserved' }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  children.push(child)
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  const done = once(child, 'close').then(([code, signal]) => ({ code, signal, stdout, stderr,
    file: path.join(root, fs.readdirSync(root)[0], 'native.jsonl') }))
  return { child, done, output: () => stdout }
}

describe('development native diagnostics', () => {
  it('preserves raw terminal output and logs native stderr, split UTF-8, stdin, args, environment, and exit code', async () => {
    const native = "Lookup: Unhandled exception 'NSInternalInconsistencyException' caught in +[LULookupDefinitionModule _focusTermUsingQueue:handler:]"
    const code = `
      const data = Buffer.from(${JSON.stringify(native + '\nOlá 🦜')} );
      process.stderr.write(data.subarray(0, 70));
      setTimeout(() => { process.stderr.write(data.subarray(70, data.length - 2)); }, 20);
      setTimeout(() => { process.stderr.write(data.subarray(data.length - 2)); }, 40);
      process.stdin.setEncoding('utf8');
      let input = '';
      process.stdin.on('data', value => input += value);
      process.stdin.on('end', () => { process.stdout.write(JSON.stringify({input, args: process.argv.slice(1), env: process.env.DEV_FIXTURE_ENV})); process.exitCode = 7; });
    `
    const { child, done } = run(code, ['two words', '$literal'])
    child.stdin.end('input\n')
    const result = await done
    expect(result.code).toBe(7)
    expect(JSON.parse(result.stdout)).toStrictEqual({ input: 'input\n', args: ['two words', '$literal'], env: 'preserved' })
    expect(result.stderr.replace(/^\[dev\] Native diagnostics: .*\n/, '')).toBe(native + '\nOlá 🦜')
    const entries = records(result.file)
    expect(entries.filter(e => e.stream === 'stderr').map(e => e.text).join('')).toBe(native + '\nOlá 🦜')
    expect(entries.filter(e => e.stream === 'stdout').map(e => e.text).join('')).toBe(result.stdout)
    for (const entry of entries) expect(new Date(entry.timestamp).toISOString()).toBe(entry.timestamp)
    expect(JSON.parse(fs.readFileSync(path.join(path.dirname(result.file), 'session.json'))).completedAt).toBeTruthy()
  })

  it('bounds both rotated files, including oversized output without newlines', () => {
    const log = createSessionLog({ root: temp(), maxBytes: 512 })
    log.write('stderr', 'x'.repeat(5000))
    log.close()
    expect(fs.readdirSync(path.dirname(log.file)).sort()).toStrictEqual(['native.jsonl', 'native.jsonl.previous', 'session.json'])
    for (const file of [log.file, `${log.file}.previous`]) {
      expect(fs.statSync(file).size).toBeLessThanOrEqual(512)
      expect(records(file).every(e => e.stream === 'stderr')).toBe(true)
    }
  })

  it('retains five completed sessions, prunes abandoned sessions, and preserves live and unknown directories', () => {
    const root = temp()
    for (let i = 0; i < 8; i++) {
      const dir = path.join(root, String(i))
      fs.mkdirSync(dir)
      fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(i % 2
        ? { pid: 2147483647, startedAt: `2026-11-0${i + 1}` }
        : { pid: process.pid, startedAt: '2020', completedAt: `2026-11-0${i + 1}` }))
    }
    fs.mkdirSync(path.join(root, 'active'))
    fs.writeFileSync(path.join(root, 'active/session.json'), JSON.stringify({ pid: process.pid, startedAt: '2020' }))
    fs.mkdirSync(path.join(root, 'unknown'))
    fs.writeFileSync(path.join(root, 'unknown/session.json'), JSON.stringify({ completedAt: 5 }))
    pruneSessions(root)
    expect(fs.readdirSync(root).sort()).toStrictEqual(['3', '4', '5', '6', '7', 'active', 'unknown'])
  })

  it('warns once on initialization or write failure and keeps running', () => {
    const root = temp()
    const warnings = []
    const blocked = path.join(root, 'blocked')
    fs.writeFileSync(blocked, '')
    const failed = createSessionLog({ root: blocked, warn: message => warnings.push(message) })
    failed.write('stderr', 'one')
    failed.close()
    expect(failed.enabled).toBe(false)
    expect(warnings).toHaveLength(1)
    const log = createSessionLog({ root, warn: message => warnings.push(message) })
    fs.rmSync(log.file)
    fs.mkdirSync(log.file)
    log.write('stderr', 'one')
    log.write('stderr', 'two')
    log.close()
    expect(warnings).toHaveLength(2)
  })

  it('runs the child even when logging cannot initialize, and reports spawn failure', async () => {
    const blocked = path.join(temp(), 'blocked')
    fs.writeFileSync(blocked, '')
    const warnings = []
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const result = await launchDev({ command: process.execPath, args: ['-e', "console.log('still running')"],
      stdout, stderr, log: createSessionLog({ root: blocked, warn: message => warnings.push(message) }) })
    expect(result.code).toBe(0)
    expect(stdout.read().toString()).toBe('still running\n')
    expect(warnings).toHaveLength(1)
    const failure = await launchDev({ command: path.join(temp(), 'missing'), args: [], stdout, stderr,
      log: createSessionLog({ root: temp() }) })
    expect(failure.code).toBe(1)
    expect(stderr.read().toString()).toContain('Failed to launch')
  })

  it.skipIf(process.platform === 'win32')('forwards interrupts to the whole development process group', async () => {
    const { child, done, output } = run(`
      const {spawn} = require('node:child_process');
      const grandchild = spawn(process.execPath, ['-e', "process.on('SIGINT', () => {console.log('grandchild stopped'); process.exit(0)}); console.log('ready'); setInterval(() => {}, 1000)"], {stdio: ['ignore', 'inherit', 'inherit']});
      process.on('SIGINT', () => { grandchild.once('close', () => process.exit(0)); });
      setInterval(() => {}, 1000);
    `)
    while (!output().includes('ready')) await new Promise(resolve => setTimeout(resolve, 20))
    child.kill('SIGINT')
    const result = await done
    expect(result.signal).toBe('SIGINT')
    expect(result.stdout).toContain('grandchild stopped')
    expect(records(result.file).at(-1).text).toContain('signal=SIGINT')
  }, 10_000)

  it.skipIf(process.platform === 'win32')('preserves SIGTERM termination', async () => {
    const { child, done, output } = run("console.log('ready'); setInterval(() => {}, 1000)")
    while (!output().includes('ready')) await new Promise(resolve => setTimeout(resolve, 20))
    child.kill('SIGTERM')
    expect((await done).signal).toBe('SIGTERM')
  })
})
