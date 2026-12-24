// No workspace without a folder — Phase 23.4 (Remote Works Like Local REQ-033 AC6, INV-09)
// Test Plan: remote-works-like-local §4.5.13
//
// Every call of `addWorkspace` in CoOperate's renderer source passes a folder: the
// menus, the switcher, the chooser and launch can't make a workspace without one.
// Two calls are known to give their folder a moment later, by connecting it:
// the shipped connect form behind the chooser's interim "Add a server…" (until
// its own steps, REQ-029) and the E2E harness's connect. Neither is a menu, the
// switcher or launch.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const RENDERER = path.resolve(__dirname, '../..')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return sources(full)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : []
  })
}

/** Each `addWorkspace(` call in the renderer, with whether it names a folder. */
function calls(): Array<{ file: string; line: number; text: string; noFolder: boolean }> {
  const found: Array<{ file: string; line: number; text: string; noFolder: boolean }> = []
  for (const file of sources(RENDERER)) {
    readFileSync(file, 'utf8').split('\n').forEach((text, index) => {
      if (!/\baddWorkspace\(/.test(text) || /^\s*(\/\/|\*)/.test(text)) return
      // The definition and its type aren't calls.
      if (/addWorkspace\((name\?|name\?:)/.test(text) || /addWorkspace\(name\?, rootPath\?/.test(text)) return
      const args = text.slice(text.indexOf('addWorkspace(') + 'addWorkspace('.length)
      // No argument, or only a name: no folder.
      const noFolder = /^\s*\)/.test(args) || /^[^,()]*\)/.test(args)
      found.push({ file: path.relative(RENDERER, file), line: index + 1, text: text.trim(), noFolder })
    })
  }
  return found
}

const CONNECTS_A_FOLDER = new Set(['lib/e2eHarness.ts'])

describe('T-U-23.4.30 no path makes a workspace without a folder', () => {
  it('every addWorkspace call in the renderer names a folder, except the E2E harness, which connects one at once', () => {
    const all = calls()
    expect(all.length).toBeGreaterThan(3)
    const withoutFolder = all.filter(call => call.noFolder)
    expect(withoutFolder.map(call => call.file).filter(file => !CONNECTS_A_FOLDER.has(file))).toStrictEqual([])
  })

  it('the menus\' and the switcher\'s ways in, the chooser and launch never call addWorkspace with no folder', () => {
    const userFacing = calls().filter(call => /^(App\.tsx|nav\/|chooser\/|lib\/runAction|lib\/workspace\/|ui\/)/.test(call.file))
    expect(userFacing.length).toBeGreaterThan(0)
    expect(userFacing.filter(call => call.noFolder)).toStrictEqual([])
  })

  it('the scan sees a call with no folder (it can fail)', () => {
    const args = 'addWorkspace()'.slice('addWorkspace('.length)
    expect(/^\s*\)/.test(args)).toBe(true)
    expect(/^[^,()]*\)/.test("'name')")).toBe(true)
    expect(/^[^,()]*\)/.test("name, '/folder')")).toBe(false)
  })
})
