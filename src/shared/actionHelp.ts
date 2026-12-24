import { BRAND } from './brand'
import { cliText } from './i18n/cliText'
import { BUILTIN_COMMAND_NAMES, type ActionDeclaration, type InputDeclaration } from './actionSchema'
import { actionHelpExamples } from './actionArguments'
import type { ExtensionDeclaration } from './extensionDeclaration'

const cli = BRAND.pinned.cliCommand
export function extensionIndex(rows: Array<{ id: string; whenToUse: string }>) {
  return rows.map(({id, whenToUse}) => ({
    id, whenToUse: whenToUse.trim().split(/(?<=[.!?])\s|\n/)[0],
    ...((BUILTIN_COMMAND_NAMES as readonly string[]).includes(id) ? {command: `${cli} extension call ${id} <action>`} : {}),
  })).sort((a,b) => a.id.localeCompare(b.id))
}

export function formatIndex(rows: ReturnType<typeof extensionIndex>): string {
  return [cliText('actionHelp.extensions'), ...rows.map(row => `  ${row.id}  ${row.whenToUse}${row.command ? cliText('actionHelp.builtInName', { command: row.command }) : ''}`)].join('\n')
}

// Built when asked for, so no help text is frozen at module load.
const builtins = (): Record<string, ActionDeclaration> => ({
  undo: {title:cliText('actionHelp.undo.title'), description:cliText('actionHelp.undo.description'), access:'write', uses:[], inputs:{change:{type:'text',required:true,meaning:cliText('actionHelp.undo.change')}}, returns:{type:'nothing',meaning:cliText('actionHelp.undo.returns')}},
  refresh: {title:cliText('actionHelp.refresh.title'), description:cliText('actionHelp.refresh.description'), access:'read', uses:[], returns:{type:'nothing',meaning:cliText('actionHelp.refresh.returns')}},
})

const commonErrors = () => ({
  'item-required': cliText('actionErrors.itemRequired'),
  'invalid-input': cliText('actionErrors.invalidInput'),
  'source-missing': cliText('actionErrors.sourceMissing'),
  'connector-untested': cliText('actionErrors.connectorUntested'),
  'not-found': cliText('actionErrors.notFound'),
  'unexpected': cliText('actionErrors.unexpected'),
})
const writeErrors = () => ({
  'busy': cliText('actionErrors.busy'),
  'read-only': cliText('actionErrors.readOnly'),
  'changed-outside': cliText('actionErrors.changedOutside'),
  'contract': cliText('actionErrors.contract'),
  'open-elsewhere': cliText('actionErrors.openElsewhere'),
  'read-only-file': cliText('actionErrors.readOnlyFile'),
  'invalid-plan': cliText('actionErrors.invalidPlan'),
  'check-failed': cliText('actionErrors.checkFailed'),
  'write-failed': cliText('actionErrors.writeFailed'),
})
const undoErrors = () => ({
  'changed-since': cliText('actionErrors.undoChangedSince'),
  'expired': cliText('actionErrors.undoExpired'),
  'not-undoable': cliText('actionErrors.undoNotUndoable'),
})

const serverErrors = () => ({
  'approval-required': cliText('actionErrors.approvalRequired'),
  'unreachable': cliText('actionErrors.unreachable'),
  'no-access': cliText('actionErrors.noAccess'),
})
const serverWriteErrors = () => ({ 'not-undoable': cliText('actionErrors.notUndoable') })
const newFileErrors = () => ({ 'no-file': cliText('actionErrors.noFile') })

/** The errors CoOperate can return for this action because of the sources it uses. */
function sourceErrors(declaration: ExtensionDeclaration, action: ActionDeclaration) {
  const sources = action.uses.map(id => declaration.sources?.[id]).filter(source => !!source)
  const server = sources.some(source => source.kind === 'mcp')
  return {
    ...(server ? serverErrors() : {}),
    ...(server && action.access === 'write' ? serverWriteErrors() : {}),
    ...(sources.some(source => source.kind !== 'mcp' && source.starts === 'new-file') ? newFileErrors() : {}),
  }
}

function usage(id: string, inputs: Record<string,InputDeclaration>, identifiers: Record<string,string>) {
  if (id === 'undo') return 'undo <change>'
  if (id === 'refresh') return 'refresh [--item <item>]'
  return [id, ...Object.entries(inputs).map(([key,input]) => {
    const type = input.type === 'record' ? identifiers[input.in ?? ''] ?? 'id' : input.type === 'list' ? input.of ?? 'text' : input.type
    const flag = input.type === 'yesno' ? `--${key}` : `--${key} <${type}>`
    return (input.required ? flag : `[${flag}]`) + (input.type === 'list' ? '...' : '')
  })].join(' ')
}

export function extensionHelp(declaration: ExtensionDeclaration, version: number, identifiers: Record<string,string> = {}) {
  const actions = Object.entries({...declaration.actions, ...builtins()}).map(([id, action]) => ({id,title:action.title,description:action.description,usage:usage(id,action.inputs ?? {},identifiers)}))
  const skills = (declaration.skills ?? []).map(({name,description,for: actions}) => ({name,description,for:actions}))
  return {
    id:declaration.id, name:declaration.name, ...(declaration.icon && {icon:declaration.icon}), version, whenToUse:declaration.whenToUse, actions,
    sources:Object.entries(declaration.sources ?? {}).map(([id,{title,meaning,access}]) => ({id,title,meaning,access})),
    skills, more:`${cli} ${declaration.id} <action> --help`,
  }
}

export function actionHelp(declaration: ExtensionDeclaration, id: string, identifiers: Record<string,string> = {}) {
  const action = declaration.actions?.[id] ?? builtins()[id]
  if (!action) return null
  return {
    extension:declaration.id, extensionName:declaration.name, ...(declaration.icon && {icon:declaration.icon}), id, title:action.title, description:action.description, usage:usage(id,action.inputs ?? {},identifiers),
    inputs: Object.entries(action.inputs ?? {}).map(([name,input]) => ({...input, name, required:input.required === true})),
    returns:action.returns,
    errors:{...commonErrors(),...(action.access === 'write' ? writeErrors() : {}),...sourceErrors(declaration,action),...(id === 'undo' ? undoErrors() : {}),...action.errors},
    examples:actionHelpExamples(declaration.id,{[id]:action}),
    skills:(declaration.skills ?? []).filter(skill => skill.for.includes(id)).map(({name,description}) => ({name,description})),
  }
}

export function formatActionHelp(help: NonNullable<ReturnType<typeof actionHelp>>): string {
  return [`${cli} ${help.extension} ${help.usage}`, help.description, '', cliText('actionHelp.inputs'), ...help.inputs.map(i => `  --${i.name} <${i.type}> (${i.required ? cliText('actionHelp.required') : cliText('actionHelp.optional')})  ${i.meaning}`),
    help.returns.of ? cliText('actionHelp.returnsOf', { type: help.returns.type, of: help.returns.of, meaning: help.returns.meaning }) : cliText('actionHelp.returns', { type: help.returns.type, meaning: help.returns.meaning }),
    cliText('actionHelp.errors'), ...Object.entries(help.errors).map(([code,message]) => `  ${code}: ${message}`),
    ...(help.examples.length ? [cliText('actionHelp.examples'),...help.examples.flatMap(e=>[`  ${e.meaning}`,`    ${e.command}`,`    ${JSON.stringify(e.input)}`])] : []),
    ...(help.skills.length ? [cliText('actionHelp.skills'),...help.skills.map(s=>`  ${s.name}: ${s.description}`)] : []),
  ].join('\n')
}

export function formatExtensionHelp(help: ReturnType<typeof extensionHelp>): string {
  return [cliText('actionHelp.nameAndVersion', { name: help.name, version: help.version }), help.whenToUse, '', cliText('actionHelp.actions'),
    ...help.actions.flatMap(a => [`  ${a.usage}`,`      ${a.description}`]),
    ...(help.sources.length ? ['', cliText('actionHelp.sources'), ...help.sources.map(s=>`  ${s.id} (${s.title}, ${s.access}): ${s.meaning}`)] : []),
    ...(help.skills.length ? [cliText('actionHelp.skills'), ...help.skills.map(s=>`  ${s.name}: ${cliText('actionHelp.skillUse', { description: s.description, actions: s.for.join(', ') })}`)] : []),
    cliText('actionHelp.more', { command: help.more }),
  ].join('\n')
}
