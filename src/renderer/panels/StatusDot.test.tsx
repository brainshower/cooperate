// @vitest-environment jsdom
// Test Plans: window-top-declutter §4.1.1, window-top-declutter §4.1.2, pi-agent-panel §4.1.25
import { HandPalm, XCircle } from '@phosphor-icons/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { t } from '../../shared/i18n'
import { StatusDot } from '../../agent/renderer/status/StatusDot'
function markup(element: React.ReactElement) {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(element)
  return host.firstElementChild!
}

test.each(['needs-input', 'waiting-on-user'] as const)('T-I-001 draws a hand for %s with its accessible status', status => {
  const mark = markup(<StatusDot status={status} size={6} ring />)
  expect(mark.tagName).toBe('svg')
  expect(mark.innerHTML).toBe(markup(<HandPalm />).innerHTML)
  expect(mark.getAttribute('width')).toBe('12')
  expect(mark.getAttribute('data-agent-status')).toBe(status)
  expect(mark.getAttribute('aria-label')).toBe(t(status === 'needs-input' ? 'overview:status.dot.needsInput' : 'overview:status.dot.waitingOnUser'))
  expect(mark.getAttribute('style')).toContain('color:var(--status-needs-input)')
})

test.each([
  ['working', '--status-working'],
  ['waiting-on-sub-agents', '--status-waiting'],
  ['idle', '--text-secondary'],
  ['closed', '--text-muted'],
] as const)('T-I-002 preserves the %s dot', (status, token) => {
  const mark = markup(<StatusDot status={status} />)
  expect(mark.tagName).toBe('SPAN')
  expect(mark.getAttribute('style')).toContain('border-radius:50%')
  expect(mark.getAttribute('style')).toContain(status === 'idle' ? `background:transparent;box-shadow:inset 0 0 0 1.5px var(${token})` : `background:var(${token})`)
})

test.each([[5, 10], [6, 12], [7, 12]])('T-I-005 draws a filled X-circle for failed at dot size %s', (size, width) => {
  const mark = markup(<StatusDot status="failed" size={size} />)
  expect(mark.tagName).toBe('svg')
  expect(mark.getAttribute('width')).toBe(String(width))
  expect(mark.innerHTML).toBe(markup(<XCircle weight="fill" />).innerHTML)
  expect(mark.getAttribute('style')).toContain('color:var(--status-failed)')
  expect(mark.getAttribute('aria-label')).toBe(t('overview:status.dot.failed'))
  expect(mark.getAttribute('data-agent-status')).toBe('failed')
})

test('T-U-112 WorkspacePanelRow and DockTabBar render the shared StatusDot and carry no dot styles of their own', () => {
  for (const file of ['../sidebar/WorkspacePanelRow.tsx', '../docking/DockTabBar.tsx']) {
    const source = readFileSync(resolve(__dirname, file), 'utf8')
    expect(source).toContain("import { StatusDot } from '../../agent/renderer/status/StatusDot'")
    expect(source).toMatch(/<StatusDot status=\{statusFromAgentState\(/)
    expect(source).not.toMatch(/statusColor|bg-status|text-status|cate-notif-pulse/)
    // The rename validation also uses a status token, independently of the dot.
    const hasRenameField = file.endsWith('DockTabBar.tsx')
    const sharedColors = new Set(['var(--status-needs-input)'])
    if (hasRenameField) sharedColors.add('var(--status-failed)')
    expect(new Set(source.match(/var\(--status-[a-z-]+\)/g) ?? [])).toStrictEqual(sharedColors)
    if (hasRenameField) {
      const failureColors = source.split('\n').filter(line => line.includes('var(--status-failed)'))
      expect(failureColors.every(line => line.includes('renameError'))).toBe(true)
    }
    if (file.endsWith('WorkspacePanelRow.tsx')) {
      const dismiss = source.match(/<button[^>]*data-window-needs-dismiss[^>]*>/)?.[0]
      expect(dismiss).toContain('var(--status-needs-input)')
      // The accessible name is the resource read at this call site, and it reads "Dismiss".
      expect(dismiss).toContain("aria-label={t('workspace:panelRow.dismiss')}")
      expect(t('workspace:panelRow.dismiss')).toBe('Dismiss')
    }
    // Remaining round marks are the runtime-connection and port dots, never agent status.
    for (const line of source.split('\n').filter(line => line.includes('rounded-full'))) expect(line).toMatch(/\$\{color\}|bg-muted/)
  }
})
