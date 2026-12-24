import { BRAND } from './brand'
import { cliText } from './i18n/cliText'
import type { ActionDeclaration, InputDeclaration } from './actionSchema'

export type ActionFlags = Record<string, Array<string | boolean>>

/** The CLI supplies file and stdin readers for inputs which explicitly name them. */
export async function actionFlagInputs(action: ActionDeclaration | undefined, flags: ActionFlags, io: {
  read(path: string): string; stdin(): Promise<string>; absolute(path: string): string
}): Promise<Record<string, unknown>> {
  let stdin: Promise<string> | undefined
  async function scalar(type: InputDeclaration['type'] | undefined, value: string | boolean, name: string) {
    if (type === 'yesno' && typeof value === 'boolean') return value
    if (typeof value !== 'string') throw new Error(cliText('errors.actionFlagValue', { flag: '--' + name }))
    if (type === 'markdown' && value === '-') return stdin ??= io.stdin()
    if (type === 'markdown' && value.startsWith('@')) return io.read(value.slice(1))
    if (type === 'file') return io.absolute(value)
    if (type === 'object') throw new Error(cliText('errors.actionObjectInput', { name }))
    if (type === 'number') return value.trim() && Number.isFinite(Number(value)) ? Number(value) : value
    if (type === 'yesno') throw new Error(cliText('errors.actionYesno', { name }))
    return value
  }
  const entries = await Promise.all(Object.entries(flags).map(async ([name, values]) => {
    const field = action?.inputs?.[name]
    if (field?.type === 'list') return [name, await Promise.all(values.map(v => scalar(field.of,v,name)))]
    if (values.length !== 1) throw new Error(cliText('errors.actionFlagOnce', { name }))
    return [name, await scalar(field?.type, values[0], name)]
  }))
  return Object.fromEntries(entries)
}

/** Both forms of a help example are derived from the same manifest input. */
export function actionHelpExamples(extension: string, actions: Record<string, ActionDeclaration> = {}) {
  return Object.entries(actions).flatMap(([action, declaration]) =>
    (declaration.examples ?? []).filter(example => example.help !== false).map(({ meaning, input }) => {
      const command = [BRAND.pinned.cliCommand, extension, action]
      if (Object.keys(input).length) {
        // The JSON option represents every input type, including objects, literal
        // markdown starting with @, repeated values, and text starting with --.
        const json = JSON.stringify(input)
        command.push('--input', "'" + json.replaceAll("'", "'\\''") + "'")
      }
      return { action, meaning, command: command.join(' '), input }
    }))
}
