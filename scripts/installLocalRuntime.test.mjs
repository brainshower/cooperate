// What the release unpacks is what the app takes as installed, so its first launch doesn't unpack it again.
// Test Plan: remote-connection §4.4.1
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'

vi.mock(import('electron'), () => ({ app: { isPackaged: false, getAppPath: () => '/', getPath: () => '/' } }))

import { LocalSubprocessTransport } from '../src/main/runtime/transports/localTransport'
import { installRuntime, sourceContract } from './installLocalRuntime.mjs'
import { RUNTIME_FEATURES, RUNTIME_PROTOCOL_VERSION } from '../src/runtime/protocol'

let dir, tarball, root
const version = '9.9.9-dev.1', target = 'darwin-arm64'
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'install-runtime-'))
  root = path.join(dir, 'runtime')
  const tree = path.join(dir, 'tree')
  mkdirSync(path.join(tree, 'runtime/bin'), { recursive: true })
  for (const file of ['runtime/bin/node', 'runtime/bin/node.exe', 'runtime.cjs']) writeFileSync(path.join(tree, file), 'made up')
  chmodSync(path.join(tree, 'runtime/bin/node'), 0o755)
  tarball = path.join(dir, 'runtime-host.tgz')
  execFileSync('tar', ['-czf', tarball, '-C', tree, '.'])
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const app = () => new LocalSubprocessTransport({ root: dir, id: 'local', tarballPath: tarball, installRoot: path.join(root, version), target })
const install = () => installRuntime({ tarball, version, target, root })

test('the app finds it installed, in the folder the app would use', async () => {
  await expect(app().isInstalled(version)).resolves.toBe(false)
  const { dir: made, already } = install()
  expect(already).toBe(false)
  expect(made).toBe(await app().installDir())
  await expect(app().isInstalled(version)).resolves.toBe(true)
  expect(readdirSync(path.join(root, version))).toHaveLength(1)
})

test('a second run leaves it alone; another build of the same version gets its own folder', async () => {
  const first = install()
  expect(install()).toStrictEqual({ dir: first.dir, already: true })
  writeFileSync(path.join(dir, 'tree/runtime.cjs'), 'another build')
  execFileSync('tar', ['-czf', tarball, '-C', path.join(dir, 'tree'), '.'])
  const second = install()
  expect(second.dir).not.toBe(first.dir)
  expect(existsSync(first.dir)).toBe(true)
})

test('replaces an incomplete folder, and a package that can\'t be unpacked leaves nothing behind', async () => {
  mkdirSync(await app().installDir(), { recursive: true })
  install()
  await expect(app().isInstalled(version)).resolves.toBe(true)
  writeFileSync(tarball, 'not a package')
  expect(install).toThrow()
  expect(readdirSync(path.join(root, version)).filter(name => name.includes('staging'))).toStrictEqual([])
})

test('T-U-23.1.18 the unpacked copy carries contract.json (release, contract, features, processor), as the app writes it', async () => {
  const contract = { contract: 7, features: ['a', 'b'] }
  const { dir: made } = installRuntime({ tarball, version, target, root, contract })
  expect(JSON.parse(readFileSync(path.join(made, 'contract.json'), 'utf8'))).toStrictEqual({ release: version, contract: 7, features: ['a', 'b'], processor: target })
})

test('T-U-23.1.18 by default the manifest names the contract this source speaks', () => {
  const { dir: made } = install()
  const manifest = JSON.parse(readFileSync(path.join(made, 'contract.json'), 'utf8'))
  expect(sourceContract()).toStrictEqual({ contract: RUNTIME_PROTOCOL_VERSION, features: [...RUNTIME_FEATURES] })
  expect(manifest).toStrictEqual({ release: version, processor: target, contract: RUNTIME_PROTOCOL_VERSION, features: [...RUNTIME_FEATURES] })
})

test('T-U-23.1.18 a copy already there is left alone; the app adds a missing manifest when it next checks it', async () => {
  const { dir: made } = install()
  rmSync(path.join(made, 'contract.json'))
  expect(install()).toStrictEqual({ dir: made, already: true })
  expect(existsSync(path.join(made, 'contract.json'))).toBe(false)
  await expect(app().isInstalled(version)).resolves.toBe(true)
  expect(JSON.parse(readFileSync(path.join(made, 'contract.json'), 'utf8'))).toMatchObject({ release: expect.any(String), processor: target })
})
