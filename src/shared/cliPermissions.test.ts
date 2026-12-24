import { BRAND } from './brand'
import { t } from './i18n'
// Permission matrix structure — Test Plan §3.3 (T-U-030 … T-U-033).

import { describe, expect, it, test } from 'vitest'
import {
  CLI_ACCESS_LEVELS,
  cliAccessLabel,
  CLI_PERMISSIONS,
  cliPermissionCellByKey,
  cliPermissionCellFor,
  cliPermissionDenied,
  cliPermissionForMethod,
} from './cliPermissions'
import { DEFAULT_SETTINGS } from './types'

const browser = CLI_PERMISSIONS.find((s) => s.id === 'browser')!

describe('REQ-021 defaults', () => {
  it('T-U-030 (Phase C clause) Read true, Navigate true, Control false', () => {
    expect(DEFAULT_SETTINGS.cliBrowserReadEnabled).toBe(true)
    expect(DEFAULT_SETTINGS.cliBrowserNavigateEnabled).toBe(true)
    // The load-bearing one: Control is off by default (REQ-021).
    expect(DEFAULT_SETTINGS.cliBrowserControlEnabled).toBe(false)
  })

  // The Search clause, deferred from Phase C by Test Plan amendment A-3 because
  // REQ-014 is scoped to Phase E. The Phase C placeholder that asserted the key
  // was ABSENT is deleted here, as the plan's Phase E block requires.
  it('T-U-030 (Search clause, REQ-014) the Search key defaults to true', () => {
    expect('cliSearchEnabled' in DEFAULT_SETTINGS).toBe(true)
    expect(DEFAULT_SETTINGS.cliSearchEnabled).toBe(true)
  })
})

describe('REQ-017 three cells on the Browser surface', () => {
  // T-U-031's Search-key clause is Phase E work (Test Plan amendment A-3).
  it('T-U-031 (Phase C clause) cliPermissionCellByKey resolves the new Navigate key', () => {
    const cell = cliPermissionCellByKey('cliBrowserNavigateEnabled')
    expect(cell.access).toBe('Navigate')
    expect(cell.code).toBe('browser-navigate-disabled')
    // The pre-existing keys still resolve.
    expect(cliPermissionCellByKey('cliBrowserReadEnabled').access).toBe('Read')
    expect(cliPermissionCellByKey('cliBrowserControlEnabled').access).toBe('Control')
  })

  it('T-U-031 (Search clause, REQ-014) cliPermissionCellByKey resolves the Search key', () => {
    const cell = cliPermissionCellByKey('cliSearchEnabled')
    expect(cell.code).toBe('search-disabled')
    expect(cliPermissionDenied(cell)).toBe(
      `search-disabled: enable Search → ${cell.access} in ${BRAND.name} Global Settings → Terminal agents. Only a person can turn this on, and every call that needs it fails until then, so don't retry.`,
    )
    // Search is its own surface, gated by no Browser cell (REQ-014).
    const search = CLI_PERMISSIONS.find((s) => s.id === 'search')!
    expect(cliPermissionCellFor(search, 'Control')).toBe(cell)
    expect(cliPermissionForMethod('cate.search.query')).toBe(cell)
    for (const access of CLI_ACCESS_LEVELS) {
      expect(cliPermissionCellFor(browser, access)?.key).not.toBe('cliSearchEnabled')
    }
    // ...and no Browser method resolves to it, in either direction.
    expect(cliPermissionForMethod('cate.browser.readCommand')?.key).not.toBe('cliSearchEnabled')
    expect(cliPermissionForMethod('cate.browser.eval')?.key).not.toBe('cliSearchEnabled')
  })

  it('T-U-031 the Browser row exposes exactly three cells', () => {
    const cells = CLI_ACCESS_LEVELS.map((a) => cliPermissionCellFor(browser, a))
    expect(cells.every(Boolean)).toBe(true)
    expect(cells.map((c) => c!.access)).toStrictEqual(['Read', 'Navigate', 'Control'])
  })

  it('T-U-032 a surface with fewer than three cells still resolves', () => {
    const notifications = CLI_PERMISSIONS.find((s) => s.id === 'notifications')!
    expect(cliPermissionCellFor(notifications, 'Read')).toBeUndefined()
    expect(cliPermissionCellFor(notifications, 'Navigate')).toBeUndefined()
    expect(cliPermissionCellFor(notifications, 'Control')?.key).toBe('cliNotifyEnabled')
    // It still gates its own methods — the missing cells are not a denial.
    expect(cliPermissionForMethod('cate.ui.notify')?.key).toBe('cliNotifyEnabled')

    // Every non-Browser surface has no navigate cell, and none of them break.
    for (const surface of CLI_PERMISSIONS.filter((s) => s.id !== 'browser')) {
      expect(cliPermissionCellFor(surface, 'Navigate')).toBeUndefined()
      expect(() => cliPermissionForMethod(`${surface.prefixes[0]}anything`)).not.toThrow()
    }
  })
})

describe('REQ-023 denial errors name the cell', () => {
  it('T-U-033 the three Browser cells have distinct codes and error text', () => {
    const cells = CLI_ACCESS_LEVELS.map((a) => cliPermissionCellFor(browser, a)!)
    const codes = cells.map((c) => c.code)
    expect(new Set(codes).size).toBe(3)
    expect(codes).toStrictEqual([
      'browser-read-disabled',
      'browser-navigate-disabled',
      'browser-control-disabled',
    ])

    for (const cell of cells) {
      expect(cliPermissionDenied(cell))
        .toBe(`${cell.code}: enable Browser → ${cell.access} in ${BRAND.name} Global Settings → Terminal agents. Only a person can turn this on, and every call that needs it fails until then, so don't retry.`)
    }
  })

  it('T-U-033 every cell in the matrix has a unique code and a tooltip detail', () => {
    const all = CLI_PERMISSIONS.flatMap((s) =>
      CLI_ACCESS_LEVELS.map((a) => cliPermissionCellFor(s, a)).filter(Boolean))
    expect(new Set(all.map((c) => c!.code)).size).toBe(all.length)
    for (const cell of all) expect(t(cell!.detailKey).length).toBeGreaterThan(0)
  })
})

test('T-U-2.2.42 every Phase 2.2 panel verb has an explicit permission classification', () => {
  const read = [
    'cate.panel.list', 'cate.panel.claims', 'cate.panel.target.set', 'cate.panel.target.clear',
    'cate.panel.target.current', 'cate.panel.find', 'cate.panel.history',
  ]
  const control = ['cate.panel.claim', 'cate.panel.release', 'cate.panel.rename', 'cate.panel.close']
  for (const method of read) expect(cliPermissionForMethod(method)?.access, method).toBe('Read')
  for (const method of control) expect(cliPermissionForMethod(method)?.access, method).toBe('Control')
})

test('T-U-048 cate.agent.overview is Read-tier on the Agents surface', () => {
  expect(cliPermissionForMethod('cate.agent.overview')).toMatchObject({ key: 'cliAgentReadEnabled', access: 'Read' })
})

test('surface labels, column headings and cell tooltips resolve to English', () => {
  expect(CLI_PERMISSIONS.map((s) => t(s.labelKey))).toStrictEqual(
    ['Browser', 'Workspace', 'Terminal', 'Panels', 'Editor', 'Notifications', 'Agents', 'Search', 'External tools'],
  )
  expect(CLI_ACCESS_LEVELS.map(cliAccessLabel)).toStrictEqual(['Read', 'Navigate', 'Control'])
  expect(t(cliPermissionCellByKey('cliEditorReadEnabled').detailKey)).toBe('Read which file the active editor panel is showing.')
})

test('T-U-21b.1.03 reads external tool descriptions and puts both call commands in Control', () => {
  expect(cliPermissionForMethod('cate.tools.list')?.key).toBe('cliToolsReadEnabled')
  expect(cliPermissionForMethod('cate.tools.describe')?.key).toBe('cliToolsReadEnabled')
  expect(cliPermissionForMethod('cate.tools.call')?.key).toBe('cliToolsControlEnabled')
  expect(cliPermissionForMethod('cate.tools.callMany')?.key).toBe('cliToolsControlEnabled')
})
