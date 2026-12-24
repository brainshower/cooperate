// T-I-23.3.07 — a running agent rereads its models file when asked (Always-On Server
// Fixes REQ-006 AC1, AC3; Spec §7.3, ASSUMPTION-03).
// Test Plan: always-on-server-fixes §4.2.2
//
// The real agent launcher (src/runtime/piLauncher.mjs) through the Pi harness, with a
// made-up OpenAI-compatible provider in its models.json (no request is ever made). A
// running agent answers its model list from what it read at start; the refresh frame
// (`refreshCredentials`, the one `syncCustomModelsToOpenSessions` now sends) makes it
// read the file again.
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { requireHarnessNode, startPi, type PiHarness } from '../../test/piHarness/harness'

const FIXTURE = path.resolve('src/test/piHarness/fixtures/models-0.80.6.json')
const active: PiHarness[] = []
afterEach(async () => { for (const pi of active.splice(0)) await pi.stop() })

async function writeModels(pi: PiHarness, ids: string[]): Promise<void> {
  const models = JSON.parse(await readFile(FIXTURE, 'utf8')) as { providers: Record<string, { models: Array<{ id: string }> }> }
  models.providers['custom-openai'].models = ids.map(id => ({ id }))
  await writeFile(path.join(pi.agentDir, 'models.json'), JSON.stringify(models, null, 2))
}

const customIds = async (pi: PiHarness) => (await pi.client.getAvailableModels())
  .filter(model => model.provider === 'custom-openai').map(model => model.id).sort()

describe.skipIf(!!requireHarnessNode())('T-I-23.3.07 a running agent rereads its models file', () => {
  it('a model added to the file is listed after the refresh, and a removed one is gone', async () => {
    const pi = await startPi([], { configFiles: { 'models.json': FIXTURE } })
    active.push(pi)
    await expect(customIds(pi)).resolves.toStrictEqual(['fixture-model'])

    await writeModels(pi, ['fixture-model', 'fixture-model-2'])
    // F-16: without the refresh the running agent keeps what it read at start.
    await expect(customIds(pi)).resolves.toStrictEqual(['fixture-model'])
    await pi.client.refreshCredentials()
    await expect(customIds(pi)).resolves.toStrictEqual(['fixture-model', 'fixture-model-2'])

    await writeModels(pi, ['fixture-model-2'])
    await pi.client.refreshCredentials()
    await expect(customIds(pi)).resolves.toStrictEqual(['fixture-model-2'])
  }, 60_000)
})
