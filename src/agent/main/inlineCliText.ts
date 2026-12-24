import { CLI_RESOURCES, cliDefaults } from '../../shared/i18n/cliText'

/** `cliText` as the installed pack runs it: the CLI resources and the registry values written in,
 *  filled the same way as src/shared/i18n/cliText.ts. */
function standaloneCliText(): string {
  return `const CLI_RESOURCES = ${JSON.stringify(CLI_RESOURCES)} as const
const CLI_DEFAULTS: Record<string, string | number> = ${JSON.stringify(cliDefaults())}
function cliText(key: string, params: Record<string, string | number> = {}): string {
  const template = key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), CLI_RESOURCES)
  if (typeof template !== 'string') throw new Error('no CLI text for ' + key)
  const values: Record<string, string | number> = { ...CLI_DEFAULTS, ...params }
  return template.replace(/\\{\\{(\\w+)\\}\\}/g, (token, name: string) => (name in values ? String(values[name]) : token))
}`
}

/** The pack's source with the CLI text written in place of its app-relative import. */
export function inlineCliText(source: string): string {
  return source.replace(/import \{ cliText \} from ['"](?:\.\.\/)+shared\/i18n\/cliText['"]/, () => standaloneCliText())
}
