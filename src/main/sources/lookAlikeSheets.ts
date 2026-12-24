// A sheet added to a connected workbook that looks like the one a source uses (REQ-031.9): the
// same column headings, in the same order. Offered once the user refreshes, asked once per sheet
// for each item, never switched by itself. A switch keeps the item on its sheet until the
// extension's tests pass on the new one (workspaceSources.ts).
import { extname } from 'node:path'
import type { FileSourceDeclaration } from '../../shared/actionSchema'
import type { ItemSourceBinding, ItemSourceRow } from '../../shared/extensionData'
import { lookAlikeGroups } from './engines/spreadsheet/lookAlike'

/** The contract an item's source reads and writes with: the installed one, on the sheet the user
 *  switched to, when they did. */
export function contractOnSheet(text: string, binding?: Pick<ItemSourceBinding, 'sheet'>): string {
  return binding?.sheet ? JSON.stringify({ ...JSON.parse(text), sheet: binding.sheet }) : text
}

/** The sheet a source uses, when it is a list on a named sheet of an `.xlsx` that another sheet
 *  could stand in for. An Excel table belongs to its own sheet, so a list named by its table is not. */
export function sheetInUse(source: FileSourceDeclaration, path: string, contractText: string): string | null {
  if (source.kind !== 'spreadsheet' || source.connector || extname(path).toLowerCase() !== '.xlsx') return null
  const contract = JSON.parse(contractText) as { sheet?: unknown; table?: unknown }
  return typeof contract.sheet === 'string' && !contract.table ? contract.sheet : null
}

/** The binding after a look at the workbook's sheets now, or null when nothing changes. The first
 *  look only notes which sheets are there; after it, a look-alike sheet not among them and never
 *  offered is offered. An unanswered offer whose sheet no longer looks alike is dropped. */
export function lookedAtSheets(binding: ItemSourceBinding, headings: Record<string, string[]>, current: string): ItemSourceBinding | null {
  if (!binding.sheets) return { ...binding, sheets: Object.keys(headings) }
  const alike = lookAlikeGroups(headings).find(group => group.includes(current)) ?? []
  const kept = (binding.lookAlike ?? []).filter(offer => offer.answer !== 'offered' || alike.includes(offer.sheet))
  const fresh = alike.filter(sheet => sheet !== current && !binding.sheets!.includes(sheet) && !kept.some(offer => offer.sheet === sheet))
  if (!fresh.length && kept.length === (binding.lookAlike ?? []).length) return null
  const lookAlike = [...kept, ...fresh.map(sheet => ({ sheet, answer: 'offered' as const }))]
  const { lookAlike: _old, ...rest } = binding
  return { ...rest, ...(lookAlike.length && { lookAlike }) }
}

/** What a source row offers: the latest sheet offered and not yet answered, a failed Switch first. */
export function lookAlikeOffer(binding: ItemSourceBinding, headings: Record<string, string[]>, current: string): ItemSourceRow['lookAlike'] {
  const waiting = (binding.lookAlike ?? []).filter(offer => offer.answer === 'offered' || offer.answer === 'failed')
  const offer = waiting.find(one => one.answer === 'failed') ?? waiting.at(-1)
  if (!offer) return undefined
  const sheets = lookAlikeGroups(headings).find(group => group.includes(current)) ?? [current, offer.sheet]
  return { sheet: offer.sheet, current, sheets, ...(offer.failure && { failure: offer.failure }) }
}
