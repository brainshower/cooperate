// The CLI part of the runtime tarball (CoOperate Rename REQ-006, REQ-016): staged
// under the registry's command name, and the staged bundle prints its help from
// the CLI resources. Stages into a temp folder; no tarball is built.
// Test Plans: cooperate-rename §4.1.6, cooperate-rename §4.2.2, optimization-capture §4.7.8
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, test } from 'vitest'
import { BRAND } from './brand.mjs'
import { cliStageLayout, stageCateCli } from './runtimeCliStage.mjs'
import { SWAPPED_BRAND } from '../src/test/brandSwap'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const nodeTarget = `node${process.versions.node.split('.')[0]}`
const OLD = BRAND.pinned.cliCommand

let stageDir
const roots = []
beforeAll(async () => {
  stageDir = mkdtempSync(path.join(tmpdir(), 'cli-stage-test-'))
  roots.push(stageDir)
  await stageCateCli({ stageDir, repoRoot, nodeTarget, brand: SWAPPED_BRAND })
}, 60_000)
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Run the staged CLI under the test's node, with only the given env. */
function cli(args, env = {}) {
  const result = spawnSync(process.execPath, [path.join(stageDir, 'zzcmd', 'dist', 'cli.cjs'), ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
  })
  return { code: result.status, stdout: result.stdout, stderr: result.stderr }
}

describe('staged CLI layout', () => {
  it('T-U-20.1.11 staging with a swapped cliCommand produces zzcmd/bin/zzcmd, zzcmd/bin/zzcmd.cmd, zzcmd/dist/cli.cjs and no old-name folder', () => {
    expect(readdirSync(stageDir)).toStrictEqual(['zzcmd'])
    expect(readdirSync(path.join(stageDir, 'zzcmd', 'bin')).sort()).toStrictEqual(['zzcmd', 'zzcmd.cmd'])
    expect(existsSync(path.join(stageDir, 'zzcmd', 'dist', 'cli.cjs'))).toBe(true)
    expect(existsSync(path.join(stageDir, OLD))).toBe(false)
    expect(cliStageLayout(SWAPPED_BRAND)).toStrictEqual({
      folder: 'zzcmd',
      cli: path.join('zzcmd', 'dist', 'cli.cjs'),
      launcher: path.join('zzcmd', 'bin', 'zzcmd'),
      windowsLauncher: path.join('zzcmd', 'bin', 'zzcmd.cmd'),
    })
  })

  it('T-U-20.1.11 the launchers are executable, run the staged bundle relative to themselves, and name only the configured command', () => {
    const launcher = path.join(stageDir, 'zzcmd', 'bin', 'zzcmd')
    expect(statSync(launcher).mode & 0o111).not.toBe(0)
    for (const file of [launcher, `${launcher}.cmd`]) {
      const text = readFileSync(file, 'utf8')
      expect(text).toContain('zzcmd')
      expect(text).toMatch(/\.\.[\\/]dist[\\/]cli\.cjs/)
      expect(text).not.toContain('{{')
      expect(text).not.toMatch(new RegExp(`\\b${OLD}\\b`))
    }
    expect(readFileSync(launcher, 'utf8').startsWith('#!/bin/sh\n')).toBe(true)
  })

  it('T-U-20.1.11 the real registry stages under its own command name', () => {
    expect(cliStageLayout()).toStrictEqual({
      folder: OLD,
      cli: path.join(OLD, 'dist', 'cli.cjs'),
      launcher: path.join(OLD, 'bin', OLD),
      windowsLauncher: path.join(OLD, 'bin', `${OLD}.cmd`),
    })
  })
})

describe('staged CLI text', () => {
  it('T-U-20.1.33 the staged cli.cjs --help prints English help naming the command, with no raw resource keys', () => {
    const { code, stdout, stderr } = cli(['--help'])
    expect(code).toBe(0)
    expect(stderr).toBe('')
    expect(stdout.startsWith('Usage:\n  zzcmd browser ')).toBe(true)
    expect(stdout).toContain(`Browser page commands use native agent-browser syntax. ${BRAND.name} pins them`)
    const usageLines = stdout.split('\n').filter(line => /^ {2}\S/.test(line))
    expect(usageLines.length).toBeGreaterThan(20)
    for (const line of usageLines) expect(line.startsWith('  zzcmd '), line).toBe(true)
    expect(stdout).not.toMatch(/\{\{|\bhelp\.main\b|\bcli\./)
    expect(stdout).not.toMatch(new RegExp(`\\b${OLD} `))
  })

  it('T-U-20.1.33 subcommand help built from tables (map, data, extension) is filled in the bundle', () => {
    for (const command of ['map', 'data', 'extension']) {
      const { code, stdout } = cli([command, '--help'])
      expect(code, command).toBe(0)
      expect(stdout.startsWith(`Usage: zzcmd ${command} <command>`), command).toBe(true)
      expect(stdout, command).not.toContain('{{')
      expect(stdout.split('\n').length, command).toBeGreaterThan(5)
    }
  })

  it('T-U-20.1.33 stays plain English with the UI pseudo-locale switch on', () => {
    const plain = cli(['--help'])
    const pseudo = cli(['--help'], { CATE_I18N_PSEUDO: '1' })
    expect(pseudo.stdout).toBe(plain.stdout)
    expect(pseudo.stdout).not.toMatch(/[⟦⟧]/)
  })

  it('T-U-20.1.33 a usage error and the missing-endpoint error name the configured command', () => {
    const usage = cli(['no-such-command'])
    expect(usage.code).toBe(2)
    expect(usage.stderr).toBe("zzcmd: unknown command: no-such-command\nTry 'zzcmd --help' for usage.\n")
    const endpoint = cli(['panel', 'list'])
    expect(endpoint.code).toBe(3)
    expect(endpoint.stderr.startsWith('zzcmd: the zzcmd CLI endpoint is not available in this shell (ZZ_API/ZZ_TOKEN unset).\n')).toBe(true)
    expect(execFileSync(process.execPath, [path.join(stageDir, 'zzcmd', 'dist', 'cli.cjs'), '--version'], { encoding: 'utf8' })).toMatch(/^zzcmd cli \d+\n$/)
  })
})


test('T-U-24.2.32 the staged CLI runs the dependency-free journal reader', () => {
  const result = cli(['dev', 'journal', 'help'])
  expect(result.code).toBe(0)
  expect(result.stderr).toBe('')
  expect(result.stdout).toContain('read Harness Journal folders')
})
