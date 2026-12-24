import { BRAND } from './brand'
import type { NsKey } from './i18n'
import checks from './i18n/locales/en/extensionChecks.json'

/** A key of the install checks' resources (`extensionChecks`), without the prefix. */
export type ExtensionCheckKey = NsKey<'extensionChecks'>

/** The English text of an install-check problem: the agent, the CLI and the install card read it
 *  as written, whatever the display language. The CLI checks inputs with these too, so this reads
 *  the resource directly, as cliText does, and keeps i18next out of the CLI bundle. The resource
 *  stays an i18next namespace, so a window can show the same key translated. */
export function checkText(key: ExtensionCheckKey, params: Record<string, string | number> = {}): string {
  const template = key.split('.').reduce<unknown>(
    (node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined),
    checks,
  )
  // eslint-disable-next-line messages/no-hardcoded-message -- a programming error (a key with no text), never shown
  if (typeof template !== 'string') throw new Error(`no install-check text for ${key}`)
  const values: Record<string, string | number> = { appName: BRAND.name, ...params }
  return template.replace(/\{\{(\w+)\}\}/g, (token, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : token))
}
