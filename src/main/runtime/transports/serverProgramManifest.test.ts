// Remote connection — every copy the app unpacks carries its contract manifest — Phase: 23, sub-phase 1 (REQ-008, REQ-020)
// Test Plan: remote-connection §4.4.1
//
// Another computer decides whether it can start a copy from the `contract.json`
// beside it (§7.2 item 7). The extract command runs in a real /bin/sh against a
// temporary folder with a made-up package, never a real home.

import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/', getPath: () => '/' } }))

import { buildExtractCommand } from './transport'
import { CONTRACT_MANIFEST, ownManifest, parseManifest } from './serverProgramSetup'
import { RUNTIME_VERSION } from '../../../runtime/version'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'server copy '))
  const tree = path.join(dir, 'tree')
  mkdirSync(path.join(tree, 'runtime', 'bin'), { recursive: true })
  writeFileSync(path.join(tree, 'runtime', 'bin', 'node'), 'made up')
  chmodSync(path.join(tree, 'runtime', 'bin', 'node'), 0o755)
  writeFileSync(path.join(tree, 'runtime.cjs'), 'made up')
  execFileSync('tar', ['-czf', path.join(dir, 'pkg.tgz'), '-C', tree, '.'])
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const extract = () =>
  execFileSync('sh', ['-c', buildExtractCommand(`'${RUNTIME_VERSION}:abc'`, 'EXTRACT_OK', 'linux-x64')], { cwd: dir, encoding: 'utf8' })

describe('REQ-008 the server copy\'s manifest', () => {
  it('T-U-23.1.18 unpacking writes contract.json (release, contract, features, processor) before the .ok marker', () => {
    expect(extract()).toContain('EXTRACT_OK')
    const manifest = parseManifest(readFileSync(path.join(dir, CONTRACT_MANIFEST), 'utf8'))
    expect(manifest).toStrictEqual(ownManifest('linux-x64'))
    expect(manifest).toMatchObject({ release: RUNTIME_VERSION, processor: 'linux-x64' })
    expect(typeof manifest!.contract).toBe('number')
    expect(Array.isArray(manifest!.features)).toBe(true)
    expect(readFileSync(path.join(dir, '.ok'), 'utf8')).toBe(`${RUNTIME_VERSION}:abc`)
  })

  it('T-U-23.1.18 when the manifest can\'t be written the copy is never marked complete', () => {
    mkdirSync(path.join(dir, CONTRACT_MANIFEST)) // a folder where the file goes: the write fails
    expect(extract).toThrow()
    expect(existsSync(path.join(dir, '.ok'))).toBe(false)
  })
})
