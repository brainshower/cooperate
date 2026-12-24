// Test Plan: phase-3b-pi-runtime §4.3
import { afterEach, describe, expect, it } from 'vitest'
import path from 'node:path'
import { startPi, requireHarnessNode, type PiHarness } from '../../test/piHarness/harness'

const active: PiHarness[] = []
afterEach(async () => { for (const pi of active.splice(0)) await pi.stop() })
async function harness(options: Parameters<typeof startPi>[1] = {}) {
  const pi = await startPi([], options); active.push(pi); return pi
}
describe.skipIf(!!requireHarnessNode())('stock Pi model discovery', () => {
  it('T-I-3b.3.01 lists extension model metadata', async () => {
    const pi = await harness()
    await expect(pi.client.getAvailableModels()).resolves.toStrictEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'faux', id: 'faux-1', name: 'Faux 1', contextWindow: 128000, reasoning: true }),
    ]))
  })
  it('T-I-3b.3.02 lists hand-authored models.json providers', async () => {
    const pi = await harness({ configFiles: { 'models.json': path.resolve('src/test/piHarness/fixtures/models-0.80.6.json') } })
    await expect(pi.client.getAvailableModels()).resolves.toStrictEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'custom-openai', id: 'fixture-model' }),
    ]))
  })
  it('T-I-3b.3.03 returns mapped reasoning levels and only off for non-reasoning', async () => {
    const pi = await harness()
    await expect(pi.client.getAvailableThinkingLevels()).resolves.toStrictEqual(['off', 'minimal', 'low', 'medium', 'high'])
    await pi.client.setModel('faux', 'faux-max')
    await expect(pi.client.getAvailableThinkingLevels()).resolves.toStrictEqual(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
    await pi.client.setThinkingLevel('max')
    await expect(pi.client.getState()).resolves.toMatchObject({ thinkingLevel: 'max' })
    await pi.client.setModel('faux', 'faux-basic')
    await expect(pi.waitFor('thinking_level_changed', event => event.level === 'off')).resolves.toMatchObject({ level: 'off' })
    await expect(pi.client.getState()).resolves.toMatchObject({ thinkingLevel: 'off' })
    await expect(pi.client.getAvailableThinkingLevels()).resolves.toStrictEqual(['off'])
  })
  it('T-I-3b.3.04 Pi clamps max and emits a level agreeing with get_state', async () => {
    const pi = await harness()
    await pi.client.setThinkingLevel('max')
    await expect(pi.waitFor('thinking_level_changed')).resolves.toMatchObject({ level: 'high' })
    await expect(pi.client.getState()).resolves.toMatchObject({ thinkingLevel: 'high' })
  })
})
