import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { customProviderId } from './customProviderId'

// The id rule the main process enforces before it writes an endpoint to models.json
// (`PROVIDER_ID_PATTERN` in agent/main/customModels.ts).
const PROVIDER_ID_PATTERN = /^custom-openai(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?$/

test('phase17 T-U-044 generates valid ids with empty and duplicate names', () => {
  const results = [
    customProviderId('My Server!', []),
    customProviderId('My Local Server!', []),
    customProviderId('!!!', []),
    customProviderId('☀', []),
    customProviderId('Local', ['custom-openai-local']),
    customProviderId('Local', ['custom-openai-local', 'custom-openai-local-2']),
  ]
  expect(results).toStrictEqual([
    'custom-openai-my-server',
    'custom-openai-my-local-server',
    'custom-openai-endpoint',
    'custom-openai-endpoint',
    'custom-openai-local-2',
    'custom-openai-local-3',
  ])
  for (const id of results) expect(id).toMatch(PROVIDER_ID_PATTERN)
  // The pattern above is the one main enforces.
  const main = readFileSync(path.resolve(__dirname, '../agent/main/customModels.ts'), 'utf8')
  expect(main).toContain(`const PROVIDER_ID_PATTERN = ${String(PROVIDER_ID_PATTERN)}`)
})
