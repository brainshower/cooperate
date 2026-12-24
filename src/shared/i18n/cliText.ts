// =============================================================================
// CLI text: everything the CLI prints (help, usage errors, its own errors) and
// the messages the app sends back to it. English only, whatever the UI language
// or the pseudo switch (INV-04), so it is NOT an i18next namespace and never
// goes through the UI instance: a future UI language cannot reach it.
//
// The command name is never typed into a resource: it is `{{command}}`, filled
// from the brand registry, as `{{appName}}` is. No i18next here, so the CLI
// bundle stays small and the text cannot follow UI state.
// =============================================================================

import { BRAND } from '../brand'
import cli from './cli/en.json'

type Leaves<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : Leaves<T[K], `${Prefix}${K}.`>
}[keyof T & string]

/** A CLI resource key (`help.main`, `errors.tryHelp`, `app.askNeedsIdentity`). */
export type CliKey = Leaves<typeof cli>

/** The CLI resources, for tests that walk every string. */
export const CLI_RESOURCES = cli

/** The registry values every CLI string may use. */
export function cliDefaults(): { command: string; appName: string } {
  return { command: BRAND.pinned.cliCommand, appName: BRAND.name }
}

/** The English text of a CLI resource, with `{{name}}` placeholders filled from
 *  `params` and the registry. Throws on an unknown key: printing a raw key is
 *  never right. */
export function cliText(key: CliKey, params: Record<string, string | number> = {}): string {
  const template = key.split('.').reduce<unknown>(
    (node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined),
    cli,
  )
  // eslint-disable-next-line messages/no-hardcoded-message -- a missing resource key is a programming error
  if (typeof template !== 'string') throw new Error(`no CLI text for ${key}`)
  const values: Record<string, string | number> = { ...cliDefaults(), ...params }
  return template.replace(/\{\{(\w+)\}\}/g, (token, name: string) => (name in values ? String(values[name]) : token))
}

const PLURALS = new Intl.PluralRules('en')

/** A counted CLI resource: `<key>_one` or `<key>_other`, chosen by `count` as i18next does, with
 *  `{{count}}` filled. */
export function cliPlural(key: CliPluralKey, count: number, params: Record<string, string | number> = {}): string {
  return cliText(`${key}_${PLURALS.select(count) === 'one' ? 'one' : 'other'}` as CliKey, { ...params, count })
}

/** A CLI key that has `_one` and `_other` forms, without the suffix. */
export type CliPluralKey = CliKey extends infer K ? K extends `${infer Base}_one` ? Base : never : never
