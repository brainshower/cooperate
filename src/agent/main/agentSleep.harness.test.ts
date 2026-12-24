import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, vi, test } from 'vitest'
import { startPi } from '../../test/piHarness/harness'
import { AgentLifecycleController, isRunning, runAgentTurn } from './agentLifecycle'

test('real Pi resumes full context, settings, modes and cumulative tokens without changing earlier transcript', { timeout: 30000 }, async () => {
  const pi = await startPi([{ type: 'message', text: 'Remember the secret: marigold' }], { args: [
    '-e', path.resolve('src/agent/extensions/cooperate-plan-mode/index.ts'),
    '-e', path.resolve('src/agent/extensions/cooperate-canvas-mode/index.ts'),
  ] })
  const lifecycle = new AgentLifecycleController(pi.client, { publish: () => {}, onChange: () => pi.client.refreshSleep() })
  pi.consume(event => lifecycle.dispatch(event as { type: string }))
  const failure = vi.fn()
  try {
    await runAgentTurn(pi.client, lifecycle, 'Remember marigold, then wait.')
    await pi.client.setModel('faux', 'faux-max')
    await pi.client.setThinkingLevel('high'); await pi.client.setAutoCompaction(false)
    await pi.client.setSessionName('Same chat')
    await pi.client.prompt('/plan 0'); await pi.client.prompt('/canvas inspect')
    const before = await pi.client.getState() as any
    const raw = await readFile(before.sessionFile, 'utf8')
    const stats = await pi.client.getSessionStats() as any
    pi.client.configureSleep({ delayMs: () => 20, eligible: () => !isRunning(lifecycle.lifecycle.state), wakeFailed: failure })
    await vi.waitFor(() => expect(pi.client.isSleeping()).toBe(true))
    await expect(pi.client.getSessionStats()).resolves.toStrictEqual(stats)
    await expect(readFile(before.sessionFile, 'utf8')).resolves.toBe(raw)
    expect(lifecycle.lifecycle.state).toBe('settled')
    await runAgentTurn(pi.client, lifecycle, 'What secret did I give you?')
    const context = JSON.parse(await readFile(path.join(pi.dir, 'faux-model-context.json'), 'utf8'))
    expect(JSON.stringify(context.messages)).toContain('Remember marigold, then wait.')
    const prompt = await readFile(path.join(pi.dir, 'faux-final-system-prompt.txt'), 'utf8')
    expect(prompt).toContain('user selected zero researchers'); expect(prompt).toContain('Canvas access is INSPECT ONLY')
    const after = await pi.client.getState() as any
    expect(after).toMatchObject({ model: { provider: 'faux', id: 'faux-max' }, sessionFile: before.sessionFile, sessionId: before.sessionId, sessionName: 'Same chat', thinkingLevel: 'high', autoCompactionEnabled: false })
    expect((await readFile(before.sessionFile, 'utf8')).startsWith(raw)).toBe(true)
    expect((await pi.client.getSessionStats() as any).tokens.total).toBeGreaterThan(stats.tokens.total)
    expect(failure).not.toHaveBeenCalled(); expect(pi.consumerErrors).toStrictEqual([])
  } finally { lifecycle.dispose(); await pi.stop() }
})
