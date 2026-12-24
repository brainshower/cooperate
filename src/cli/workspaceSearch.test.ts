import { expect, test } from 'vitest'
import { buildRequest, parseCli, parseFileTarget } from './workspaceCli'
import { cliPermissionForMethod, CLI_PERMISSIONS } from '../shared/cliPermissions'
import { DEFAULT_SETTINGS } from '../shared/types'
function request(...args: string[]) { const parsed = parseCli(args); return buildRequest(parsed.positionals, parsed.flags) }
test('T-U-030/031: additive workspace dispatch and mutually exclusive modes, repeated globs and usage', () => {
  expect(request('workspace', 'search', 'contract', 'negotiation', '--include', '*.pdf', '--include', '*.txt', '--exclude', 'draft*', '--limit', '3', '--cursor', '20')).toStrictEqual({ method: 'cate.workspace.search', args: { query: 'contract negotiation', mode: 'rank', includes: ['*.pdf', '*.txt'], excludes: ['draft*'], limit: 3, cursor: '20' } })
  for (const [flag, mode] of [['--regex', 'regex'], ['--literal', 'literal'], ['--files', 'filename']]) expect(request('workspace', 'search', 'x', flag).args.mode).toBe(mode)
  expect(request('workspace', 'read', 'plan.pdf', '--section', 'p12')).toStrictEqual({ method: 'cate.workspace.read', args: { path: 'plan.pdf', section: 'p12' } })
  expect(request('workspace', 'outline', 'plan.pdf')).toStrictEqual({ method: 'cate.workspace.outline', args: { path: 'plan.pdf' } })
  expect(request('workspace', 'status')).toStrictEqual({ method: 'cate.workspace.status', args: {} })
  expect(() => request('workspace', 'search', 'x', '--rank', '--regex')).toThrow('mutually exclusive')
  expect(() => request('workspace', 'search')).toThrow('query')
  expect(() => request('workspace', 'search', 'x', '--limit', '0')).toThrow('limit')
  expect(() => request('workspace', 'outline', 'x', '--section', 'p1')).toThrow('only valid')
  expect(request('search', 'web', 'query').method).toBe('cate.search.query')
})
test('T-U-036 PDF single numeric target becomes page while text line/column stays unchanged', () => {
  expect(parseFileTarget('report.pdf')).toStrictEqual({ path: 'report.pdf' })
  expect(parseFileTarget('report.pdf:12')).toStrictEqual({ path: 'report.pdf', page: 12 })
  expect(parseFileTarget('report.pdf:-1')).toStrictEqual({ path: 'report.pdf', page: -1 })
  expect(parseFileTarget('main.ts:-1')).toStrictEqual({ path: 'main.ts:-1' })
  expect(parseFileTarget('report.pdf:12:3')).toStrictEqual({ path: 'report.pdf', line: 12, column: 3 })
  expect(parseFileTarget('report.PDF:0')).toStrictEqual({ path: 'report.PDF', page: 0 })
  expect(parseFileTarget('report.pdf:bad')).toStrictEqual({ path: 'report.pdf:bad' })
  expect(parseFileTarget('main.ts:12:3')).toStrictEqual({ path: 'main.ts', line: 12, column: 3 })
  expect(parseFileTarget('C:\\docs\\report.pdf:3')).toStrictEqual({ path: 'C:\\docs\\report.pdf', page: 3 })
})
test('T-U-034/035: workspace has a single default-enabled Read cell and get remains under it', () => {
  const surface = CLI_PERMISSIONS.find(row => row.id === 'workspace')!
  expect(surface.control).toBeUndefined()
  expect(surface.navigate).toBeUndefined()
  expect(DEFAULT_SETTINGS.cliWorkspaceReadEnabled).toBe(true)
  for (const verb of ['get', 'search', 'read', 'status', 'outline']) expect(cliPermissionForMethod(`cate.workspace.${verb}`)?.key).toBe('cliWorkspaceReadEnabled')
  expect(CLI_PERMISSIONS.find(row => row.id === 'editor')!.readMethods).not.toContain('cate.editor.active')
})
