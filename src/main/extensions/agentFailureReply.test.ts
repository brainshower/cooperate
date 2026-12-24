// Test Plan: journal-improvements §3.1
import { describe, expect, it } from 'vitest'
import { completeAgentFailure } from './agentFailureReply'
import { ACCEPTED_KEY_FORMS } from '../../shared/terminalKeys'
import { CAUSE_LIMIT, toolFailureProblems } from '../../shared/toolFailure'

const context = { method: 'cate.browser.readCommand', panelId: 'panel-7', pageAddress: 'https://shop.example.test/cart?id=991', elapsedMs: 10_012 }

describe('T-U-24.3.13 the endpoint completes a failed reply to one of the agent\u2019s tools', () => {
  it('a page-loading reply says how long it waited, on which page host, and what to do next', () => {
    expect(completeAgentFailure({ error: 'page-loading' }, { ...context, method: 'cate.browser.search' })).toStrictEqual({
      ok: false, code: 'page-loading', message: 'The page was still loading after 10 seconds.', method: 'cate.browser.search',
      panelId: 'panel-7', host: 'shop.example.test', waitedMs: 10_012, next: 'Try again in a moment, or read another page.',
    })
  })

  it('a timeout names the call\u2019s own limit', () => {
    expect(completeAgentFailure({ error: 'timeout' }, { ...context, limitMs: () => 25_000 })).toMatchObject({
      code: 'timeout', message: 'The window handling this call did not answer within 25 seconds.', waitedMs: 10_012,
    })
  })

  it('Electron\u2019s "Script failed to execute" becomes page-script-failed with the page\u2019s error as the cause, scrubbed and cut', () => {
    const failure = completeAgentFailure({ error: `Script failed to execute: TypeError: x is null at https://shop.example.test/cart?id=991 ${'z'.repeat(400)}` }, context) as Record<string, unknown>
    expect(failure).toMatchObject({ code: 'page-script-failed', message: 'A script run in the page failed.', host: 'shop.example.test' })
    expect(String(failure.cause)).toMatch(/^Script failed to execute: TypeError: x is null at shop\.example\.test z/)
    expect(Array.from(String(failure.cause)).length).toBeLessThanOrEqual(CAUSE_LIMIT)
    expect(JSON.stringify(failure)).not.toContain('id=991')
  })

  it('prose from the automation service is command-failed with the prose as its cause', () => {
    expect(completeAgentFailure({ error: 'Element is outside the viewport' }, { ...context, method: 'cate.browser.command' }))
      .toMatchObject({ code: 'command-failed', message: 'The browser command failed.', cause: 'Element is outside the viewport' })
  })

  it('an unknown key lists the keys accepted, and an unknown panel the panels there are, never a page\u2019s address', () => {
    expect(completeAgentFailure({ error: 'unsupported-key' }, { ...context, method: 'cate.terminal.press' })).toMatchObject({ code: 'unsupported-key', accepted: ACCEPTED_KEY_FORMS })
    const choices = [{ panelId: 'panel-2', type: 'browser', name: 'Shop' }]
    const unknown = completeAgentFailure({ ok: false, code: 'no-such-panel', message: 'Panel not found' }, { ...context, panelChoices: () => choices })
    expect(unknown).toMatchObject({ code: 'no-such-panel', message: 'Panel not found', accepted: choices })
    expect(completeAgentFailure({ error: 'terminal-not-found' }, { ...context, method: 'cate.terminal.read', panelChoices: () => choices })).toMatchObject({ accepted: choices })
  })

  it('keeps a reply\u2019s own code and sentence, and leaves a success alone', () => {
    expect(completeAgentFailure({ ok: false, code: 'claim-held-by-human', message: 'The person owns this browser.' }, context))
      .toMatchObject({ code: 'claim-held-by-human', message: 'The person owns this browser.', panelId: 'panel-7' })
    expect(completeAgentFailure({ ok: true, panelId: 'p' }, context)).toStrictEqual({ ok: true, panelId: 'p' })
    expect(completeAgentFailure('# Page', context)).toBe('# Page')
  })

  it('an extension\u2019s or a data item\u2019s answer with an error field is data; only ok: false is completed', () => {
    expect(completeAgentFailure({ error: 'a field of the record' }, { ...context, method: 'cate.data.read' })).toStrictEqual({ error: 'a field of the record' })
    expect(completeAgentFailure({ error: 'its own answer' }, { ...context, method: 'cate.extension.call' })).toStrictEqual({ error: 'its own answer' })
    expect(completeAgentFailure({ ok: false, error: 'no-such-item' }, { ...context, method: 'cate.data.read' })).toMatchObject({ ok: false, code: 'no-such-item' })
  })

  it('with the tool\u2019s action added by its pack, a completed reply meets the contract', () => {
    for (const error of ['timeout', 'page-loading', 'navigation-timeout', 'stale-section', 'element-not-found', 'Script failed to execute', 'no-owner']) {
      const failure = { ...(completeAgentFailure({ error }, { ...context, limitMs: () => 25_000 }) as object), action: 'browser_read' }
      expect(toolFailureProblems(failure), error).toStrictEqual([])
    }
  })
})
