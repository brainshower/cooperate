import { describe, expect, it } from 'vitest'
import {
  agentBrowserCommandAccess,
  agentBrowserCommandShowsActivity,
  allowedAgentBrowserCommands,
  isReadOnlyAgentBrowserCommand,
  validateAgentBrowserCommand,
  type AgentBrowserAccess,
} from './agentBrowserCommand'
import { cliPermissionForMethod, cliPermissionForRequest } from './cliPermissions'

describe('agent-browser command boundary', () => {
  it('separates observing and acting commands', () => {
    expect(isReadOnlyAgentBrowserCommand(['snapshot', '-i'])).toBe(true)
    expect(isReadOnlyAgentBrowserCommand(['console'])).toBe(true)
    expect(isReadOnlyAgentBrowserCommand(['console', '--clear'])).toBe(false)
    expect(isReadOnlyAgentBrowserCommand(['wait', '--text', 'Ready'])).toBe(true)
    expect(isReadOnlyAgentBrowserCommand(['wait', '--fn', 'document.body.remove()'])).toBe(false)
    expect(isReadOnlyAgentBrowserCommand(['wait', '--fn=document.body.remove()'])).toBe(false)
    expect(isReadOnlyAgentBrowserCommand(['click', '@s1e1'])).toBe(false)
  })

  it('rejects process, session, tab, and filesystem escape hatches', () => {
    expect(() => validateAgentBrowserCommand(['connect', '9222'])).toThrow()
    expect(() => validateAgentBrowserCommand(['tab', 'new'])).toThrow()
    expect(() => validateAgentBrowserCommand(['click', '#x', '--cdp', '9222'])).toThrow()
    expect(() => validateAgentBrowserCommand(['click', '#x', '--session=other'])).toThrow()
    expect(() => validateAgentBrowserCommand(['get', 'cdp-url'])).toThrow()
    expect(() => validateAgentBrowserCommand(['screenshot', '/tmp/x.png'])).toThrow()
    expect(() => validateAgentBrowserCommand(['wait', '--download', '/tmp/x.zip'])).toThrow()
    expect(() => validateAgentBrowserCommand(['wait', '--download=/tmp/x.zip'])).toThrow()
  })

  it('allows Cate refs for element screenshots and marks visible actions', () => {
    expect(validateAgentBrowserCommand(['screenshot', '@s3e9', '--annotate']))
      .toStrictEqual(['screenshot', '@s3e9', '--annotate'])
    expect(agentBrowserCommandShowsActivity(['fill', '@s1e1', 'x'])).toBe(true)
    expect(agentBrowserCommandShowsActivity(['snapshot'])).toBe(false)
    expect(validateAgentBrowserCommand(['wait', '@s2e2', '--state', 'visible', '--timeout', '3000']))
      .toStrictEqual(['wait', '@s2e2', '--state', 'visible', '--timeout', '3000'])
  })

  it('cannot smuggle an action through the read permission envelope', () => {
    expect(cliPermissionForRequest('cate.browser.readCommand', {
      command: ['snapshot', '-i'],
    })?.key).toBe('cliBrowserReadEnabled')
    expect(cliPermissionForRequest('cate.browser.readCommand', {
      command: ['click', '@s1e1'],
    })?.key).toBe('cliBrowserControlEnabled')
    expect(cliPermissionForRequest('cate.browser.readCommand', {
      command: ['wait', '--fn', 'document.body.remove()'],
    })?.key).toBe('cliBrowserControlEnabled')
    expect(cliPermissionForRequest('cate.panel.target.set', {})?.key).toBe('cliPanelReadEnabled')
  })
})

// --- Phase C: permission classification (Test Plan §3.3) ---------------------

/** Requirements §4 REQ-018 Group A. Normative: this table IS the spec's table,
 *  transcribed. T-U-020 asserts the implementation agrees with it, exhaustively. */
const GROUP_A: Record<AgentBrowserAccess, string[]> = {
  Read: ['read', 'snapshot', 'a11y', 'get', 'is', 'console', 'errors', 'screenshot', 'vitals', 'wait'],
  Navigate: ['back', 'forward', 'reload'],
  Control: [
    'click', 'dblclick', 'fill', 'type', 'press', 'select', 'check', 'uncheck', 'drag',
    'hover', 'focus', 'scroll', 'scrollintoview', 'keyboard', 'mouse', 'eval', 'cookies',
    'storage', 'clipboard', 'dialog', 'pushstate', 'highlight', 'find', 'network',
  ],
}

describe('REQ-018 verb-to-cell mapping', () => {
  it('T-U-020 is exhaustive over ALLOWED_COMMANDS + read, each verb in exactly one cell', () => {
    const mapped = [...GROUP_A.Read, ...GROUP_A.Navigate, ...GROUP_A.Control]
    const allowed = allowedAgentBrowserCommands()

    // No verb appears in two cells.
    expect(new Set(mapped).size, 'a verb is double-mapped').toBe(mapped.length)
    // The table covers the allowlist exactly — nothing missing, nothing invented.
    // Set equality both ways is what makes this exhaustive rather than sampled.
    expect([...mapped].sort()).toStrictEqual([...allowed].sort())
    // Requirements §4 describes "36 verbs plus `read`"; that 36 is the count
    // before Phase B, which added `read` to the allowlist itself. 37 either way.
    expect(allowed).toHaveLength(37)
    expect(allowed).toContain('read')
    expect(mapped).toHaveLength(37)

    // The two verbs an earlier draft of the spec table omitted, named explicitly
    // because their absence is what T-U-020 exists to catch.
    expect(GROUP_A.Control).toContain('dblclick')
    expect(GROUP_A.Control).toContain('network')

    // Every verb classifies into the cell the table assigns it.
    for (const [access, verbs] of Object.entries(GROUP_A) as [AgentBrowserAccess, string[]][]) {
      for (const verb of verbs) {
        expect(agentBrowserCommandAccess([verb]), `${verb} must be ${access}`).toBe(access)
      }
    }
  })

  it('T-U-021 every Read-cell verb classifies as Read', () => {
    for (const verb of GROUP_A.Read) expect(agentBrowserCommandAccess([verb])).toBe('Read')
  })

  it('T-U-022 every Navigate-cell verb classifies as Navigate', () => {
    expect(GROUP_A.Navigate).toStrictEqual(['back', 'forward', 'reload'])
    for (const verb of GROUP_A.Navigate) expect(agentBrowserCommandAccess([verb])).toBe('Navigate')
  })

  it('T-U-023 every Control-cell verb classifies as Control', () => {
    for (const verb of GROUP_A.Control) expect(agentBrowserCommandAccess([verb])).toBe('Control')
    for (const named of ['eval', 'cookies', 'storage', 'find', 'dblclick', 'network']) {
      expect(agentBrowserCommandAccess([named]), `${named} must be Control`).toBe('Control')
    }
  })

  it('T-U-061 argv-sensitive verbs resolve stricter than their bare cell', () => {
    expect(agentBrowserCommandAccess(['console'])).toBe('Read')
    expect(agentBrowserCommandAccess(['console', '--clear'])).toBe('Control')
    expect(agentBrowserCommandAccess(['errors'])).toBe('Read')
    expect(agentBrowserCommandAccess(['errors', '--clear'])).toBe('Control')
    expect(agentBrowserCommandAccess(['wait'])).toBe('Read')
    expect(agentBrowserCommandAccess(['wait', '--fn', 'x'])).toBe('Control')
    expect(agentBrowserCommandAccess(['find', 'role', 'button', 'click', '--name', 'Save'])).toBe('Control')
  })

  it('T-U-062 argv inspection can only move a verb stricter, never looser', () => {
    // No argv form promotes a Control verb toward Navigate or Read.
    const promotionAttempts: string[][] = [
      ['click', '--read-only'], ['eval', '--dry-run'], ['fill', '-i'],
      ['cookies', '--list'], ['storage', '--get'], ['network', '--observe'],
      ['find', 'role', 'button'], ['dblclick', '@s1e1'],
    ]
    for (const argv of promotionAttempts) {
      expect(agentBrowserCommandAccess(argv), `${argv.join(' ')} must stay Control`).toBe('Control')
    }
    // Nor does any argv form promote a Navigate verb to Read.
    for (const argv of [['back', '-i'], ['forward', '--compact'], ['reload', '--json']]) {
      expect(agentBrowserCommandAccess(argv)).toBe('Navigate')
    }
  })

  it('T-U-024 an unmapped verb resolves to Control', () => {
    // A hypothetical verb added to the allowlist without a mapping entry.
    expect(agentBrowserCommandAccess(['teleport'])).toBe('Control')
    expect(agentBrowserCommandAccess([''])).toBe('Control')
  })
})

describe('REQ-018 Group B method mapping', () => {
  it('T-U-060 each CLI subcommand maps to its host method, and each method to its cell', () => {
    const navigate = [
      'cate.browser.open',      // open, navigate, new-panel all dispatch this
      'cate.browser.tabNew',    // new-tab
      'cate.browser.tabSelect', // select-tab
      'cate.browser.tabClose',  // close-tab
      'cate.browser.viewport',
      'cate.browser.resize',
    ]
    for (const method of navigate) {
      expect(cliPermissionForMethod(method)?.key, `${method} must be Navigate`)
        .toBe('cliBrowserNavigateEnabled')
    }
    expect(cliPermissionForMethod('cate.browser.tabs')?.key).toBe('cliBrowserReadEnabled')
    // Anything else under the namespace still falls to Control.
    expect(cliPermissionForMethod('cate.browser.evaluate')?.key).toBe('cliBrowserControlEnabled')
    expect(cliPermissionForMethod('cate.browser.somethingNew')?.key).toBe('cliBrowserControlEnabled')
  })
})

describe('REQ-020 argv inspection through the request envelope', () => {
  const req = (command: unknown) => cliPermissionForRequest('cate.browser.readCommand', { command })

  it('T-U-025 a Navigate verb in a read envelope resolves to Navigate, not Read', () => {
    expect(req(['back'])?.key).toBe('cliBrowserNavigateEnabled')
    expect(req(['forward'])?.key).toBe('cliBrowserNavigateEnabled')
    expect(req(['reload'])?.key).toBe('cliBrowserNavigateEnabled')
  })

  it('T-U-026 an acting command in a read envelope still forces Control', () => {
    expect(req(['click', '@s1e4'])?.key).toBe('cliBrowserControlEnabled')
    expect(req(['eval', '1+1'])?.key).toBe('cliBrowserControlEnabled')
    expect(req(['console', '--clear'])?.key).toBe('cliBrowserControlEnabled')
    // And a genuine read verb still resolves to Read.
    expect(req(['read'])?.key).toBe('cliBrowserReadEnabled')
    expect(req(['snapshot'])?.key).toBe('cliBrowserReadEnabled')
  })

  it('T-U-027 a malformed or unparseable command resolves to Control', () => {
    for (const bad of [undefined, null, [], '', 'snapshot', [123], ['not-a-verb'], [''], {}]) {
      expect(req(bad)?.key, `${JSON.stringify(bad)} must be Control`).toBe('cliBrowserControlEnabled')
    }
  })
})

describe('REQ-007 read is a Read-tier command', () => {
  it('T-U-028 read is in ALLOWED_COMMANDS and READ_COMMANDS', () => {
    expect(allowedAgentBrowserCommands()).toContain('read')
    expect(isReadOnlyAgentBrowserCommand(['read'])).toBe(true)
    expect(validateAgentBrowserCommand(['read'])).toStrictEqual(['read'])
  })

  it('T-U-029 read rejects every entry in FORBIDDEN_OPTIONS', () => {
    // The denylist as it stands in agentBrowserCommand.ts.
    const forbidden = [
      '--allow-file-access', '--allowed-domains', '--action-policy', '--args', '--auto-connect',
      '--cdp', '--config', '--confirm-actions', '--confirm-interactive', '--color-scheme',
      '--device', '--download-path', '--enable', '--executable-path', '--extension', '--headed',
      '--headers', '--hide-scrollbars', '--ignore-https-errors', '--init-script', '--namespace',
      '--no-auto-dialog', '--profile', '--provider', '-p', '--proxy', '--proxy-bypass',
      '--restore', '--restore-check-fn', '--restore-check-text', '--restore-check-url',
      '--restore-save', '--session', '--session-name', '--state', '--user-agent', '--webgpu',
      '--engine', '--model',
    ]
    expect(forbidden).toHaveLength(39)
    for (const option of forbidden) {
      expect(() => validateAgentBrowserCommand(['read', option]), `read ${option}`).toThrow()
      expect(() => validateAgentBrowserCommand(['read', `${option}=x`]), `read ${option}=x`).toThrow()
    }
  })
})
