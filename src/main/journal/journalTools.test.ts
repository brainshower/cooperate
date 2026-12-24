// Test Plan: optimization-capture §4.1.16
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi, test } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import { JournalWriter } from './journalWriter'
import { prepareJournalFolder } from './journalAssets'
import { installJournalTools } from './journalTools'
import { SCHEMA_VERSION } from './kinds'

test('T-U-24.1.48 keeps identical tool files and preserves a newer installed tool', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-tool-'))
  try {
    await prepareJournalFolder(root, true)
    const assets = {
      schemaVersion: SCHEMA_VERSION,
      script: `export const SCHEMA_VERSION = ${SCHEMA_VERSION}\n`,
      sh: "#!/bin/sh\nembedded=''\n",
      cmd: '@echo off\nset "EMBEDDED_APP="\n',
      executable: process.platform === 'win32' ? String.raw`C:\Synthetic\app.exe` : "/synthetic/owner's app"
    }
    const tool = (...parts: string[]) => path.join(root, 'tools', ...parts)
    await installJournalTools(root, undefined)
    await expect(readFile(tool('journal.mjs'))).rejects.toMatchObject({ code: 'ENOENT' })
    await installJournalTools(root, assets)
    await expect(readFile(tool('journal.mjs'), 'utf8')).resolves.toBe(assets.script)
    await expect(readFile(tool('journal.cmd'), 'utf8')).resolves.toBe(`@echo off\r\nset "EMBEDDED_APP=${assets.executable}"\r\n`)
    if (process.platform !== 'win32') {
      expect((await stat(tool('journal'))).mode & 0o777).toBe(0o755)
      await expect(readFile(tool('journal'), 'utf8')).resolves.toBe("#!/bin/sh\nembedded='/synthetic/owner'\\''s app'\n")
    }
    await utimes(tool('journal.mjs'), 42, 42)
    await installJournalTools(root, assets)
    expect((await stat(tool('journal.mjs'))).mtimeMs).toBe(42_000)
    await writeFile(tool('journal.mjs'), 'export const SCHEMA_VERSION = 99\n')
    await writeFile(tool('journal'), 'newer launcher\n')
    await installJournalTools(root, assets)
    await expect(readFile(tool('journal.mjs'), 'utf8')).resolves.toContain('99')
    await expect(readFile(tool('journal'), 'utf8')).resolves.toBe('newer launcher\n')
  } finally { await rm(root, { recursive: true, force: true }) }
})

const toolAssets = (executable: string, version = SCHEMA_VERSION) => ({
  schemaVersion: version,
  script: `export const SCHEMA_VERSION = ${version}\n// synthetic tool\n`,
  sh: "#!/bin/sh\nembedded=''\nexec \"$embedded\"\n",
  cmd: '@echo off\nset "EMBEDDED_APP="\n"%EMBEDDED_APP%"\n',
  executable
})

test('T-U-24.1.48 replaces an older tool by rename, repairs a launcher that lost its execute bit, and writes the win32 path form on any platform', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-tool-replace-'))
  const umask = process.umask(0o077)
  try {
    await prepareJournalFolder(root, true)
    const tool = (name: string) => path.join(root, 'tools', name)
    const windowsPath = String.raw`C:\Program Files\Synthetic 100%\app.exe`
    await writeFile(tool('journal.mjs'), 'export const SCHEMA_VERSION = 0\n')
    const older = (await stat(tool('journal.mjs'))).ino
    await installJournalTools(root, toolAssets(windowsPath))
    await expect(readFile(tool('journal.mjs'), 'utf8')).resolves.toBe(toolAssets(windowsPath).script)
    // Written to a temporary file in tools/ and renamed: a new inode, no temporary file left.
    expect((await stat(tool('journal.mjs'))).ino).not.toBe(older)
    expect((await readdir(path.join(root, 'tools'))).sort()).toStrictEqual(['journal', 'journal.cmd', 'journal.mjs'])
    await expect(readFile(tool('journal.cmd'), 'utf8')).resolves.toBe('@echo off\r\nset "EMBEDDED_APP=C:\\Program Files\\Synthetic 100%%\\app.exe"\r\n"%EMBEDDED_APP%"\r\n')
    await expect(readFile(tool('journal'), 'utf8')).resolves.toBe("#!/bin/sh\nembedded='C:\\Program Files\\Synthetic 100%\\app.exe'\nexec \"$embedded\"\n")
    if (process.platform !== 'win32') {
      // A restrictive umask does not reach the launcher's mode.
      expect((await stat(tool('journal'))).mode & 0o777).toBe(0o755)
      await chmod(tool('journal'), 0o644)
      await utimes(tool('journal'), 42, 42)
      await installJournalTools(root, toolAssets(windowsPath))
      expect((await stat(tool('journal'))).mode & 0o777).toBe(0o755)
      expect((await stat(tool('journal'))).mtimeMs).toBe(42_000)
    }
  } finally {
    process.umask(umask)
    await rm(root, { recursive: true, force: true })
  }
})

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('T-U-24.1.48 a failing tool write is reported once, capture goes on, and the next start writes the tool', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-tool-failure-'))
  const folder = path.join(root, 'journal')
  const onFailure = vi.fn()
  const options = { userData: root, onFailure, tools: toolAssets('/synthetic/app'),
    build: { version: '1.0', commit: 'synthetic', build: 'test', pi: '1.0', computer: 'synthetic', electron: '1.0', node: '22', os: 'fixture', role: 'computer' } } as const
  const writer = new JournalWriter(options)
  const restarted = new JournalWriter(options)
  try {
    await mkdir(folder)
    await prepareJournalFolder(folder, true)
    await chmod(path.join(folder, 'tools'), 0o500)
    await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    await writer.checkFolder()
    expect(writer.status).toBe('recording')
    expect(onFailure.mock.calls).toStrictEqual([['assets']])
    await expect(readdir(path.join(folder, 'tools'))).resolves.toStrictEqual([])
    await writer.stop('quit')
    await chmod(path.join(folder, 'tools'), 0o700)
    await restarted.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
    expect((await readdir(path.join(folder, 'tools'))).sort()).toStrictEqual(['journal', 'journal.cmd', 'journal.mjs'])
  } finally {
    await chmod(path.join(folder, 'tools'), 0o700).catch(() => {})
    await writer.stop('quit')
    await restarted.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})

test('T-U-24.1.48 the server app\'s writer writes its own tool into its own journal, with its own path, beside this computer\'s', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'journal-tool-server-'))
  const build = { version: '1.0', commit: 'synthetic', build: 'test', pi: '1.0', computer: 'synthetic', electron: '1.0', node: '22', os: 'fixture', role: 'computer' } as const
  // This computer's app and the server app on the same machine: separate profiles, folders and executables.
  const computer = new JournalWriter({ userData: path.join(root, 'computer-profile'), onFailure: vi.fn(), build,
    tools: toolAssets('/Applications/Synthetic.app/Contents/MacOS/Synthetic') })
  const server = new JournalWriter({ userData: path.join(root, 'server-profile'), onFailure: vi.fn(), build,
    tools: toolAssets('/opt/synthetic-server/synthetic-server'), role: () => ({ role: 'server', serverId: 'srv_fixture' }) })
  // A test run writes only inside its own profile (testRunGate), so each journal sits in its profile.
  const computerFolder = path.join(root, 'computer-profile', 'journal')
  const serverFolder = path.join(root, 'server-profile', 'journal')
  const launcher = async (folder: string) => readFile(path.join(folder, 'tools', 'journal'), 'utf8')
  try {
    for (const folder of [computerFolder, serverFolder]) await mkdir(folder, { recursive: true })
    await computer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder: computerFolder, enabled: true })
    await server.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder: serverFolder, enabled: true })
    expect(server.status).toBe('recording')
    expect((await readdir(path.join(serverFolder, 'tools'))).sort()).toStrictEqual(['journal', 'journal.cmd', 'journal.mjs'])
    await expect(launcher(serverFolder)).resolves.toContain("embedded='/opt/synthetic-server/synthetic-server'")
    await expect(readFile(path.join(serverFolder, 'tools', 'journal.cmd'), 'utf8')).resolves.toContain('set "EMBEDDED_APP=/opt/synthetic-server/synthetic-server"')
    // This computer's tool names this computer's app, and the server's write did not touch it.
    await expect(launcher(computerFolder)).resolves.toContain("embedded='/Applications/Synthetic.app/Contents/MacOS/Synthetic'")
    await expect(launcher(computerFolder)).resolves.not.toContain('synthetic-server')
  } finally {
    await computer.stop('quit')
    await server.stop('quit')
    await rm(root, { recursive: true, force: true })
  }
})
