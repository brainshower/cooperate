// T-I-23.2.28 (Always-On Server REQ-027 AC2): the headless start builds the Xvfb
// invocation on Linux and refuses clearly where it's missing. The decision and the
// command are plain and tested on every platform; running the virtual display is
// Linux-only (INV-12: its skip names why).

import { spawnSync } from 'node:child_process'
import { chmodSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { englishText, type MessageRef } from '../../shared/i18n'
import { findOnPath, headlessStart, runHeadlessStart, SERVE_HEADLESS_ARG, VIRTUAL_SCREEN, XVFB_RUN } from './headlessStart'
import { SERVE_WINDOWLESS_ARG, startedWindowless } from './startServer'
import { makeTestTemp } from '../../test/testTempFolder'

const temps: string[] = []
afterEach(() => { while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true }) })
const tempDir = () => { const dir = makeTestTemp('headless-'); temps.push(dir); return dir }

const base = { exePath: '/opt/App/app', args: ['/opt/App/resources', SERVE_HEADLESS_ARG] }

describe('the headless start decides how to start (every platform)', () => {
  it('Linux with no display and xvfb-run installed: the app again under xvfb-run, windowless', () => {
    const decision = headlessStart({ ...base, platform: 'linux', env: { PATH: '/usr/bin' }, find: name => name === XVFB_RUN ? '/usr/bin/xvfb-run' : null })
    expect(decision).toStrictEqual({
      kind: 'virtualDisplay',
      command: '/usr/bin/xvfb-run',
      args: ['-a', '-s', VIRTUAL_SCREEN, '/opt/App/app', '/opt/App/resources', SERVE_WINDOWLESS_ARG],
    })
  })

  it('Linux with no display and no xvfb-run: refused, with a message that names Xvfb and how to install it', () => {
    const decision = headlessStart({ ...base, platform: 'linux', env: { PATH: '/usr/bin' }, find: () => null })
    expect(decision.kind).toBe('refused')
    const text = englishText((decision as { messageRef: MessageRef }).messageRef)
    expect(text).toContain('Xvfb')
    expect(text).toContain('apt install xvfb')
    expect(text).not.toMatch(/\{\{|main:/)
  })

  it('Linux with a display (X or Wayland) and a Mac start windowless here, with no virtual display', () => {
    const none = () => { throw new Error('not looked up') }
    expect(headlessStart({ ...base, platform: 'linux', env: { DISPLAY: ':0' }, find: none })).toStrictEqual({ kind: 'here' })
    expect(headlessStart({ ...base, platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' }, find: none })).toStrictEqual({ kind: 'here' })
    expect(headlessStart({ ...base, platform: 'darwin', env: {}, find: none })).toStrictEqual({ kind: 'here' })
    expect(startedWindowless(['/opt/App/app', SERVE_HEADLESS_ARG])).toBe(true)
  })

  it('xvfb-run is found on PATH only as an executable file', () => {
    const notExecutable = tempDir()
    const executable = tempDir()
    writeFileSync(path.join(notExecutable, XVFB_RUN), '#!/bin/sh\n')
    writeFileSync(path.join(executable, XVFB_RUN), '#!/bin/sh\n')
    chmodSync(path.join(executable, XVFB_RUN), 0o755)
    expect(findOnPath(XVFB_RUN, [notExecutable, executable].join(path.delimiter))).toBe(path.join(executable, XVFB_RUN))
    expect(findOnPath(XVFB_RUN, notExecutable)).toBeNull()
    expect(findOnPath(XVFB_RUN, undefined)).toBeNull()
  })

  it('the start runs the command detached and returns; a refusal prints why and exits 1; with a display the app goes on', () => {
    const unref = vi.fn()
    const spawn = vi.fn(() => ({ unref }))
    const printed: string[] = []
    const io = { spawn, print: (line: string) => printed.push(line), text: englishText }
    expect(runHeadlessStart({ kind: 'virtualDisplay', command: 'xvfb-run', args: ['-a'] }, io)).toStrictEqual({ goOn: false, exitCode: 0 })
    expect(spawn).toHaveBeenCalledWith('xvfb-run', ['-a'])
    expect(unref).toHaveBeenCalled()
    expect(runHeadlessStart({ kind: 'refused', messageRef: { key: 'main:serve.headless.noVirtualDisplay' } }, io)).toStrictEqual({ goOn: false, exitCode: 1 })
    expect(runHeadlessStart({ kind: 'here' }, io)).toStrictEqual({ goOn: true })
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(printed).toHaveLength(2)
    expect(printed[0]).toContain('virtual display')
    expect(printed[1]).toContain('Xvfb')
  })
})

const xvfbRun = process.platform === 'linux' ? findOnPath(XVFB_RUN, process.env.PATH) : null

describe.skipIf(process.platform !== 'linux')('the headless start on Linux (the virtual display, Xvfb, is Linux-only: REQ-027 AC2)', () => {
  it('with no display: the built invocation runs the app on a virtual display, or is refused when Xvfb is missing', () => {
    const app = path.join(tempDir(), 'app')
    // A stand-in app: it reports the display it got and its arguments.
    writeFileSync(app, '#!/bin/sh\necho "display=$DISPLAY args=$*"\n')
    chmodSync(app, 0o755)
    const decision = headlessStart({ platform: 'linux', env: { PATH: process.env.PATH }, exePath: app, args: [SERVE_HEADLESS_ARG] })
    if (!xvfbRun) {
      expect(decision.kind).toBe('refused')
      return
    }
    expect(decision.kind).toBe('virtualDisplay')
    const { command, args } = decision as { command: string; args: string[] }
    const env = { ...process.env }
    delete env.DISPLAY
    delete env.WAYLAND_DISPLAY
    const run = spawnSync(command, args, { env, encoding: 'utf8', timeout: 30_000 })
    expect(run.stdout).toMatch(new RegExp(`display=:\\d+ args=${SERVE_WINDOWLESS_ARG}`))
  })
})
