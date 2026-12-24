import { expect, test } from 'vitest'
import { checkText, type ExtensionCheckKey } from './extensionCheckText'
import { englishT, type AppKey } from './i18n'
import checks from './i18n/locales/en/extensionChecks.json'

function keys(node: unknown, prefix = ''): string[] {
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) =>
    typeof value === 'string' ? [prefix + key] : keys(value, prefix + key + '.'))
}

test('reads every install-check message as i18next does, with its values filled in', () => {
  const params = { file: 'contacts.xlsx', field: 'name', problem: 'is missing', action: 'add', source: 'people', name: 'crm',
    min: 1, max: 9, input: 'count', id: 'a', code: 'bad' }
  for (const key of keys(checks)) {
    expect(checkText(key as ExtensionCheckKey, params), key).toBe(englishT(`extensionChecks:${key}` as AppKey, params))
  }
})

test('refuses a key that has no text rather than printing the key', () => {
  expect(() => checkText('schema.noSuchProblem' as ExtensionCheckKey)).toThrow('no install-check text for schema.noSuchProblem')
})
