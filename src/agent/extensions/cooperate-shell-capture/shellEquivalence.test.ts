// Test Plan: optimization-capture §4.2.2
import { expect, it, test } from "vitest"

import { fileURLToPath } from 'node:url'
import { chmod, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startPi } from '../../../test/piHarness/harness'
import { makeTestTemp } from '../../../test/testTempFolder'

const extension = fileURLToPath(new URL('./index.ts', import.meta.url))
const cases = [
  { name: 'success', command: 'printf success', expected: 'success', exitCode: 0, outcome: 'success' },
  { name: 'nonzero', command: 'printf failed; exit 7', expected: 'Command exited with code 7', exitCode: 7, outcome: 'failure' },
  { name: 'signal', command: 'kill -TERM $$', expected: 'Command exited with code 143', exitCode: 143, outcome: 'failure' },
  { name: 'timeout', command: 'sleep 6', timeout: 1, expected: 'Command timed out', exitCode: null, outcome: 'timeout' },
  // exec: stopping kills the whole process group at once, and if sleep died before its
  // shell, bash would print "Killed: 9" into the output of one run but not the other.
  { name: 'abort', command: 'printf ready; exec sleep 6', expected: 'ready\n\nCommand aborted', exitCode: null, outcome: 'aborted' },
  { name: 'truncation', command: "awk 'BEGIN {for(i=0;i<2500;i++)print i}'", expected: '2499', exitCode: 0, outcome: 'success' },
]

type ToolResult = {
  content: [{ text: string }]
  details?: { truncation?: unknown; fullOutputPath?: string; shell?: { exitCode: number | null; outcome: string; ms: number } }
}

function visible(result: ToolResult) {
  const text = result.content[0].text
  return result.details?.fullOutputPath ? text.replaceAll(result.details.fullOutputPath, '<scratch-output>') : text
}

type Sample = { name: string; command: string; timeout?: number; expected: string }

async function execute(sample: Sample, capture: boolean, remoteTransport = false, configFiles?: Record<string, string>) {
  const { command, timeout, expected, name } = sample
  const pi = await startPi([{ type: 'tool', name: 'bash', args: { command, timeout }, resultIncludes: expected, then: 'observed' }], {
    args: capture ? ['-e', extension] : [],
    remoteTransport,
    configFiles,
  })
  try {
    await pi.client.prompt('Run the scripted shell case.')
    if (name === 'abort') {
      await pi.waitFor('tool_execution_update', event => {
        const partial = event.partialResult as Pick<ToolResult, 'content'> | undefined
        return event.toolName === 'bash' && partial?.content.some(item => item.text === 'ready') === true
      })
      await pi.client.abort()
    }
    const end = await pi.waitFor('tool_execution_end', event => event.toolName === 'bash')
    return { toolCallId: end.toolCallId, isError: end.isError, result: end.result as ToolResult }
  } finally {
    await pi.stop()
  }
}

test('T-I-24.1.06 preserves Pi behavior and adds shell metadata on direct and remote runtime transports', async () => {
  for (const sample of cases) {
    const baseline = await execute(sample, false)
    expect(baseline.result.details?.shell).toBeUndefined()
    for (const remoteTransport of [false, true]) {
      const observed = await execute(sample, true, remoteTransport)
      const shell = observed.result.details?.shell
      expect(observed.toolCallId).toBe('scripted-tool')
      expect(observed.isError).toBe(baseline.isError)
      expect(visible(observed.result)).toStrictEqual(visible(baseline.result))
      expect(visible(observed.result)).toContain(sample.expected)
      expect(observed.result.details?.truncation).toStrictEqual(baseline.result.details?.truncation)
      if (sample.name === 'truncation') expect(observed.result.details?.fullOutputPath).toBeDefined()
      expect(shell).toMatchObject({ exitCode: sample.exitCode, outcome: sample.outcome })
      expect(shell!.ms).toBeGreaterThanOrEqual(0)
      if (sample.name === 'timeout') expect(shell!.ms).toBeGreaterThanOrEqual(900)
    }
  }
}, 90_000)

test('T-I-24.1.06 applies the shellPath and shellCommandPrefix Pi settings exactly as stock Pi does', async () => {
  // Synthetic settings in the temporary agent dir: a wrapper shell that marks its
  // environment, and a command prefix that sets a second marker before each command.
  const scratch = makeTestTemp('shell-settings-')
  try {
    const wrapper = join(scratch, 'marked-bash')
    await writeFile(wrapper, '#!/bin/bash\nexport SPIKE_SHELL=wrapper\nexec /bin/bash "$@"\n')
    await chmod(wrapper, 0o755)
    const settings = join(scratch, 'settings.json')
    await writeFile(settings, JSON.stringify({ shellPath: wrapper, shellCommandPrefix: 'export SPIKE_PREFIX=applied' }))
    const sample = { name: 'shell-settings', command: `printf '%s|%s' "$SPIKE_PREFIX" "$SPIKE_SHELL"`, expected: 'applied|wrapper' }
    const configFiles = { 'settings.json': settings }
    const baseline = await execute(sample, false, false, configFiles)
    expect(visible(baseline.result)).toBe('applied|wrapper')
    for (const remoteTransport of [false, true]) {
      const observed = await execute(sample, true, remoteTransport, configFiles)
      expect(observed.isError).toBe(baseline.isError)
      expect(visible(observed.result)).toBe(visible(baseline.result))
      expect(observed.result.details?.shell).toMatchObject({ exitCode: 0, outcome: 'success' })
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}, 30_000)
