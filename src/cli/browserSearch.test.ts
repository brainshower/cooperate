import { expect, test } from 'vitest'
import { buildRequest, parseCli, formatHuman } from './workspaceCli'
import { cliPermissionForRequest } from '../shared/cliPermissions'
import { panelAccessForInvoke } from '../main/extensions/panelAccess'
import { validateAgentBrowserCommand } from '../shared/agentBrowserCommand'
const request = (...argv: string[]) => (() => { const p = parseCli(argv); return buildRequest(p.positionals, p.flags) })()
test('routes page search with scoped flags and section reads', () => {
  expect(request('browser', 'search', 'pricing', 'seats', '--limit', '3', '--refresh', '--panel', 'p')).toMatchObject({ method: 'cate.browser.search', args: { query: 'pricing seats', limit: 3, refresh: true, panelId: 'p' }, resolvePanel: 'browser' })
  expect(request('browser', 'read', '--section', 'snapshot:h:pricing')).toMatchObject({ method: 'cate.browser.readCommand', args: { command: ['read', '--section', 'snapshot:h:pricing'] } })
  expect(() => request('browser', 'search', 'pricing', '--limit', '21')).toThrow()
  expect(() => request('browser', 'search')).toThrow()
  expect(() => request('browser', 'read', '--selector', '#main', '--section', 'handle')).toThrow('section-selector-conflict')
})
test('classifies page search and section reads as Read', () => {
  expect(cliPermissionForRequest('cate.browser.search', { query: 'pricing' })?.key).toBe('cliBrowserReadEnabled')
  expect(panelAccessForInvoke('cate.browser.search', { panelId: 'p' })).toStrictEqual({ panelId: 'p', action: 'read' })
  expect(validateAgentBrowserCommand(['read', '--section', 'handle'])).toStrictEqual(['read', '--section', 'handle'])
  expect(cliPermissionForRequest('cate.browser.readCommand', { command: ['read', '--section', 'handle'] })?.key).toBe('cliBrowserReadEnabled')
})
test('renders ranked page hits and successful no matches', () => {
  expect(formatHuman('cate.browser.search', { panelId: 'p', url: 'https://example.test', hits: [{ section: 'token:h:pricing', sectionLabel: '§ Pricing', snippet: 'Seats $10', score: 1 }] })).toContain('token:h:pricing')
  expect(formatHuman('cate.browser.search', { panelId: 'p', url: 'https://example.test', hits: [] })).toContain('(no matches)')
})
