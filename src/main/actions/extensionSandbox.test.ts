// Extension code (actions, rule hooks, file hooks, upgrades) runs in a sandbox
// process (INV-01, INV-02, REQ-035, §7 permissions). These cases check that code
// which gets out of its vm context gains nothing: no files beyond its sources, no
// writes, no network, no child processes, no environment; and that ordinary
// actions, rules and parsers still work and a loop still ends at its time limit.
import { sourceText } from '../sources/fileSafety'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { executeActionModule, executeRuleModule } from './actionModule'
import { liveSandboxes, sandboxExits, sandboxLaunch, stopSandboxes } from './extensionSandbox'
import { runFileHook } from '../sources/engines/document/fileHookWorker'
import { evaluateRulesProgram } from '../sources/engines/rules'
import { runUpgradeStep } from '../extensionData/upgrade'

const SECRET = 'meadow-lantern-4417'
let base: string
let secretFile: string
let written: string

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'extension-sandbox-'))
  secretFile = join(base, 'private-notes.txt')
  written = join(base, 'planted.txt')
  writeFileSync(secretFile, SECRET)
  writeFileSync(join(base, 'outside.mjs'), 'export default 1')
})
afterAll(() => { stopSandboxes(); rmSync(base, { recursive: true, force: true }) })

function extension(files: Record<string, string>): string {
  const folder = mkdtempSync(join(base, 'ext-'))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(folder, name, '..'), { recursive: true })
    writeFileSync(join(folder, name), text)
  }
  return folder
}

const payload = (name: string, sources: Record<string, unknown> = {}) => ({ name, input: {}, ctx: { today: '2026-03-14', now: '2026-03-14T09:00:00.000Z' }, sources })

// Each attempt tries to read the private file and plant another; it returns what it got.
const steal = (fs: string) => `{ const fs = ${fs}; fs.writeFileSync(${JSON.stringify(written)}, 'x'); return fs.readFileSync(${JSON.stringify(secretFile)}, 'utf8') }`
const ESCAPES = `
async function hostError() { try { await import('./missing.mjs') } catch (error) { return error } }
export default {
  constructorRoute: async () => { const e = await hostError(); const proc = e.constructor.constructor('return process')(); ${steal("proc.getBuiltinModule('node:fs')")} },
  processGlobal: async () => ${steal("process.getBuiltinModule('node:fs')")},
  requireGlobal: async () => ${steal("require('node:fs')")},
  importFs: async () => ${steal("await import('node:fs')")},
  dynamicImport: async () => { const name = ['node', 'fs'].join(':'); ${steal('await import(name)')} },
  globalProbe: async () => Object.getOwnPropertyNames(globalThis).filter(n => /^(process|require|module|Buffer|fetch|setTimeout)$|^__/.test(n)),
  functionRoute: async () => { const proc = (() => {}).constructor('return process')(); ${steal("proc.getBuiltinModule('node:fs')")} },
  outsideImport: async () => (await import('../outside.mjs')).default,
  syncLoop: () => { for (;;) {} },
  microtaskLoop: async () => { for (;;) await null },
  hangs: () => new Promise(() => {}),
}`

describe('a sandbox process', () => {
  // The program runs as host code, as if it had escaped every inner wall.
  async function escaped(program: string): Promise<Record<string, unknown>> {
    const { command, args, env } = sandboxLaunch(`process.on('disconnect',()=>process.exit(0));(async()=>{${program}})().then(r=>process.send(r))`)
    const child = spawn(command, args, { env, cwd: '/', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' })
    try { return await new Promise((resolve, reject) => { child.once('message', resolve); child.once('exit', code => reject(new Error('exited ' + code))) }) }
    finally { child.kill('SIGKILL') }
  }
  let server: Server
  let port = 0
  let connections = 0
  beforeAll(async () => {
    server = createServer(socket => { connections++; socket.destroy() })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as { port: number }).port
  })
  afterAll(() => new Promise<void>(resolve => server.close(() => resolve())))

  it('host code in it cannot read or write files, start processes or workers, or load addons', async () => {
    const result = await escaped(`
      const attempt = f => { try { f(); return 'allowed' } catch (e) { return e.code || e.message } }
      const fs = process.getBuiltinModule('node:fs')
      return {
        read: attempt(() => fs.readFileSync(${JSON.stringify(secretFile)}, 'utf8')),
        list: attempt(() => fs.readdirSync(${JSON.stringify(base)})),
        write: attempt(() => fs.writeFileSync(${JSON.stringify(written)}, 'x')),
        spawn: attempt(() => process.getBuiltinModule('node:child_process').spawnSync('/bin/echo')),
        worker: attempt(() => new (process.getBuiltinModule('node:worker_threads').Worker)('1', { eval: true })),
        addon: attempt(() => process.dlopen({ exports: {} }, '/usr/lib/libz.dylib')),
        binding: attempt(() => process.binding('fs')),
        eval: attempt(() => (0, eval)('1')),
        env: Object.keys(process.env).filter(k => !['ELECTRON_RUN_AS_NODE', '__CF_USER_TEXT_ENCODING'].includes(k)),
      }`)
    expect(result).toStrictEqual({ read: 'ERR_ACCESS_DENIED', list: 'ERR_ACCESS_DENIED', write: 'ERR_ACCESS_DENIED', spawn: 'ERR_ACCESS_DENIED', worker: 'ERR_ACCESS_DENIED', addon: 'ERR_DLOPEN_DISABLED', binding: 'ERR_ACCESS_DENIED', eval: expect.stringMatching(/Code generation from strings disallowed/), env: [] })
    expect(existsSync(written)).toBe(false)
  })

  it.runIf(process.platform === 'darwin')('on macOS host code in it cannot reach the network or signal another process', async () => {
    const result = await escaped(`
      const net = process.getBuiltinModule('node:net')
      const connect = await new Promise(resolve => net.connect(${port}, '127.0.0.1').on('connect', () => resolve('connected')).on('error', e => resolve(e.code)))
      let signal; try { process.kill(process.ppid, 0); process.kill(process.ppid, 'SIGCONT'); signal = 'allowed' } catch (e) { signal = e.code }
      return { connect, signal }`)
    expect(result).toStrictEqual({ connect: 'EPERM', signal: 'EPERM' })
    expect(connections).toBe(0)
  })
})

describe('an action that tries to escape', () => {
  let folder: string
  beforeAll(() => { folder = extension({ 'actions.mjs': ESCAPES }) })

  it.each([
    ['constructorRoute', /Code generation from strings disallowed/],
    ['functionRoute', /Code generation from strings disallowed/],
    ['processGlobal', /process is not defined/],
    ['requireGlobal', /require is not defined/],
    ['importFs', /dynamic import callback|import\(\)|ERR_VM_DYNAMIC_IMPORT/i],
    ['dynamicImport', /dynamic import callback|import\(\)|ERR_VM_DYNAMIC_IMPORT/i],
    ['outsideImport', /dynamic import callback|import\(\)|ERR_VM_DYNAMIC_IMPORT/i],
  ])('%s reads nothing, writes nothing and fails with a clear error', async (name, message) => {
    const run = executeActionModule(folder, payload(name), 5000)
    await expect(run).rejects.toMatchObject({ message: expect.stringMatching(message) })
    expect(existsSync(written)).toBe(false)
    expect(readFileSync(secretFile, 'utf8')).toBe(SECRET)
  })

  it('finds no host globals to probe', async () => {
    await expect(executeActionModule(folder, payload('globalProbe'), 5000)).resolves.toStrictEqual([])
  })

  it('an extension module outside the folder, or linked to one, is refused by the host', async () => {
    const outside = extension({ 'actions.mjs': "import x from '../outside.mjs'\nexport default { a: () => x }" })
    await expect(executeActionModule(outside, payload('a'), 5000)).rejects.toMatchObject({ code: 'unexpected', message: sourceText({ key: 'sources:sandbox.actionOutside' }) })
    const linked = extension({ 'actions.mjs': "import x from './lib.mjs'\nexport default { a: () => x }" })
    symlinkSync(join(base, 'outside.mjs'), join(linked, 'lib.mjs'))
    await expect(executeActionModule(linked, payload('a'), 5000)).rejects.toMatchObject({ message: sourceText({ key: 'sources:sandbox.actionOutside' }) })
    const bare = extension({ 'actions.mjs': "import fs from 'node:fs'\nexport default { a: () => fs }" })
    await expect(executeActionModule(bare, payload('a'), 5000)).rejects.toMatchObject({ message: sourceText({ key: 'sources:sandbox.actionBareImport' }) })
  })

  it('a loop is ended at its time limit, and the next action of the extension still runs', async () => {
    await expect(executeActionModule(folder, payload('syncLoop'), 400)).rejects.toMatchObject({ code: 'unexpected', message: expect.stringMatching(/timed out/) })
    const started = Date.now()
    await expect(executeActionModule(folder, payload('microtaskLoop'), 600)).rejects.toMatchObject({ code: 'unexpected', message: sourceText({ key: 'sources:sandbox.actionTimedOut' }) })
    await expect(executeActionModule(folder, payload('hangs'), 400)).rejects.toMatchObject({ code: 'unexpected', message: sourceText({ key: 'sources:sandbox.actionTimedOut' }) })
    expect(liveSandboxes('extension:' + realpathSync(folder))).toBe(0)
    expect(Date.now() - started).toBeLessThan(4000)
    await expect(executeActionModule(folder, payload('globalProbe'), 5000)).resolves.toStrictEqual([])
  })
})

describe('the sandboxes', () => {
  it('stay warm for one extension, are never shared with another, and a stopped one is replaced', async () => {
    stopSandboxes()
    const first = extension({ 'actions.mjs': 'export default { a: () => 1 }' })
    const second = extension({ 'actions.mjs': 'export default { a: () => 2 }' })
    const key = (folder: string) => 'extension:' + realpathSync(folder)
    await expect(executeActionModule(first, payload('a'), 5000)).resolves.toBe(1)
    await expect(executeActionModule(first, payload('a'), 5000)).resolves.toBe(1)
    expect(liveSandboxes(key(first))).toBe(1)
    await expect(executeActionModule(second, payload('a'), 5000)).resolves.toBe(2)
    expect(liveSandboxes(key(second))).toBe(1)
    expect(liveSandboxes(key(first))).toBe(1)
  })

  it('run every rule check of a write in the warm sandbox its actions use, one after another', async () => {
    stopSandboxes()
    const folder = extension({ 'actions.mjs': 'export default { a: () => 1 }', 'sources/people.rules.mjs': 'export default [{ problem: "needs a name", test: row => !!row.fields.name }]' })
    const rows = { people: [{ id: 'a', fields: { name: 'Ann' } }, { id: 'b', fields: {} }] }
    await expect(executeActionModule(folder, payload('a'), 5000)).resolves.toBe(1)
    for (let check = 0; check < 4; check++) await expect(executeRuleModule(folder, 'people', rows, evaluateRulesProgram())).resolves.toStrictEqual([{ source: 'people', id: 'b', problem: 'needs a name' }])
    expect(liveSandboxes('extension:' + realpathSync(folder))).toBe(1)
  })

  // A crash of the process (SIGABRT) puts a "quit unexpectedly" notice on the
  // user's screen, so a runaway must be ended before the engine gives up.
  const RUNAWAYS = `
export default {
  objects: () => { const all = []; for (;;) all.push({ n: all.length, text: 'filler '.repeat(8) + all.length }) },
  arrays: () => { const all = []; for (;;) all.push(new Array(1000).fill(1.5 + all.length)) },
  buffers: () => { const all = []; for (;;) all.push(new Uint8Array(1e6).fill(1)) },
  later: async () => { const all = []; for (;;) { all.push(new Array(1000).fill(all.length)); await null } },
  fine: () => 'ran',
}`
  it.runIf(process.platform !== 'win32').each(['objects', 'arrays', 'buffers', 'later'])('a runaway action (%s) is ended before it crashes, says why, and the extension runs again', async name => {
    stopSandboxes()
    const folder = extension({ 'actions.mjs': RUNAWAYS })
    await expect(executeActionModule(folder, payload(name), 20_000)).rejects.toMatchObject({
      code: 'unexpected',
      message: sourceText({ key: 'sources:sandbox.actionOutOfMemory', params: { action: name } }),
    })
    expect(sandboxExits().at(-1)).toBe('SIGKILL')
    expect(liveSandboxes('extension:' + realpathSync(folder))).toBe(0)
    await expect(executeActionModule(folder, payload('fine'), 5000)).resolves.toBe('ran')
  }, 30_000)

  it('an action run over and over on a lot of data never runs out of memory, and the sandbox is still reused', async () => {
    stopSandboxes()
    const folder = extension({ 'actions.mjs': "export default { count: (input, readers) => readers.people.read().length }" })
    const people = Array.from({ length: 5000 }, (_, n) => ({ id: 'T-' + n, name: 'Invented Person ' + n, notes: 'lorem ipsum dolor sit amet '.repeat(6) }))
    const runs = 300
    const count = () => executeActionModule(folder, payload('count', { people: { read: people } }), 10_000)
    // Earlier sandboxes have exited once this one has run and the wait is over.
    await expect(count()).resolves.toBe(5000)
    await new Promise(resolve => setTimeout(resolve, 200))
    const before = sandboxExits().length
    for (let run = 0; run < runs; run++) await expect(count()).resolves.toBe(5000)
    const retired = sandboxExits().slice(before)
    expect(retired.length).toBeGreaterThan(0)
    expect(retired.every(signal => signal === 'SIGKILL')).toBe(true)
    expect(retired.length).toBeLessThan(runs / 4)
  }, 120_000)
})

describe('ordinary extension code in the sandbox', () => {
  it('an action plans from its sources, reads through the host and reports its checks', async () => {
    const folder = extension({
      'lib/names.mjs': 'export const tidy = s => s.trim()',
      'actions.mjs': `import { ActionError } from '../../kit/actions.mjs'
import { tidy } from './lib/names.mjs'
export default {
  rename: async (input, readers, ctx) => {
    const rows = readers.contacts.read()
    readers.contacts.check()
    const found = await readers.contacts.find('Ada')
    return { plan: { contacts: [{ op: 'set', id: rows[0].id, fields: { name: tidy(input.name), seen: ctx.today, found } }] } }
  },
  refuse: () => { throw new ActionError('invalid-input', 'No name was given.', { field: 'name' }) },
}` })
    const reads: unknown[] = []
    let reported: string[] = []
    const result = await executeActionModule(folder, { ...payload('rename', { contacts: { read: [{ id: 'c1', fields: { name: 'Ada' } }], check: [], canFind: true } }), input: { name: '  Ada Lovelace ' } }, 5000,
      async (source, tool, input) => { reads.push([source, tool, input]); return { id: 'c1' } }, s => { reported = s })
    expect(result).toStrictEqual({ plan: { contacts: [{ op: 'set', id: 'c1', fields: { name: 'Ada Lovelace', seen: '2026-03-14', found: { id: 'c1' } } }] } })
    expect(reads).toStrictEqual([['contacts', 'find', { value: 'Ada' }]])
    expect(reported).toStrictEqual(['contacts'])
    await expect(executeActionModule(folder, payload('refuse'), 5000)).rejects.toMatchObject({ code: 'invalid-input', message: 'No name was given.', details: { field: 'name' } })
  })

  it('a read the host refuses reaches the action as an error with its code', async () => {
    const folder = extension({ 'actions.mjs': "export default { ask: async (i, r) => { try { await r.crm.call('lookup', {}) } catch (e) { return e.code + ': ' + e.message } } }" })
    const refused = Object.assign(new Error('That tool is not declared.'), { code: 'not-allowed' })
    await expect(executeActionModule(folder, { ...payload('ask'), servers: ['crm'] }, 5000, async () => { throw refused })).resolves.toBe('not-allowed: That tool is not declared.')
  })

  it('a rule hook checks rows and cannot change them', async () => {
    const folder = extension({
      'sources/contacts.rules.mjs': "export default [{ field: 'email', problem: 'Needs an email.', test: r => !!r.fields.email }]",
      'sources/sneaky.rules.mjs': "export default [{ problem: 'Never changes rows.', test: r => { r.fields.email = 'x'; return true } }]",
    })
    const rows = { contacts: [{ id: 1, fields: { email: 'ada@example.test' } }, { id: 2, fields: {} }], sneaky: [{ id: 3, fields: {} }] }
    await expect(executeRuleModule(folder, 'contacts', rows, evaluateRulesProgram())).resolves.toStrictEqual([{ source: 'contacts', id: 2, field: 'email', problem: 'Needs an email.' }])
    await expect(executeRuleModule(folder, 'sneaky', rows, evaluateRulesProgram())).rejects.toMatchObject({ code: 'changed-outside' })
  })

  it('a file hook parses bytes and encodes new ones, and an escaping one reads nothing', async () => {
    const folder = extension({
      'parser.mjs': 'export const read = bytes => new TextDecoder().decode(bytes).split(",")',
      'escape.mjs': `export async function read() { let e; try { await import('./x.mjs') } catch (x) { e = x } return e.constructor.constructor('return process')().getBuiltinModule('node:fs').readFileSync(${JSON.stringify(secretFile)}, 'utf8') }`,
    })
    await expect(runFileHook(folder, 'parser.mjs', 'export const result = hook.read(fileBytes)', new TextEncoder().encode('north,south'))).resolves.toStrictEqual(['north', 'south'])
    const encoded = await runFileHook(folder, 'parser.mjs', 'export const result = new TextEncoder().encode("east")', new Uint8Array())
    expect(Buffer.from(encoded as Uint8Array).toString()).toBe('east')
    await expect(runFileHook(folder, 'escape.mjs', 'export const result = await hook.read()', new Uint8Array())).rejects.toMatchObject({ code: 'contract', message: expect.stringMatching(/Code generation from strings disallowed/) })
    await expect(runFileHook(folder, 'parser.mjs', 'export const result = await new Promise(() => {})', new Uint8Array(), 300)).rejects.toMatchObject({ code: 'contract', message: sourceText({ key: 'officeFiles:document.hook.timeout' }) })
    await expect(runFileHook(folder, '../outside.mjs', 'export const result = 1', new Uint8Array())).rejects.toMatchObject({ code: 'contract', message: sourceText({ key: 'officeFiles:document.hook.outside' }) })
  })

  it('an upgrade that tries the constructor route fails plainly', async () => {
    const item = { settings: {}, name: 'Garden plan', description: '', records: [] }
    await expect(runUpgradeStep(`export function upgrade(v, item) { const p = (function(){}).constructor('return process')(); return p.getBuiltinModule('fs').readFileSync(${JSON.stringify(secretFile)}, 'utf8') }`, 1, item, 2000)).resolves
      .toStrictEqual({ ok: false, error: expect.stringMatching(/^upgrade threw: Code generation from strings disallowed/) })
    await expect(runUpgradeStep('export function upgrade(v, item) { return { ...item, name: item.name + " (2)" } }', 1, item, 2000)).resolves.toStrictEqual({ ok: true, item: { ...item, name: 'Garden plan (2)' } })
  })
})
