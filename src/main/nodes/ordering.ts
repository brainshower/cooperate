import { createHash } from 'crypto'
import { badArgs, OrderingExhaustedError } from './errors'

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const SUFFIX = '0123456789abcdefghijklmnopqrstuvwxyz'
export const ORDER_PATTERN = /^[0-9A-Za-z]+(#[0-9a-z]{2,8})?$/
export function actorOrderToken(actor: string): string { return createHash('sha256').update(actor).digest('hex').slice(0, 6) }
function between(a: string, b: string | undefined, digits: string): string {
  let prefix = ''; let index = 0
  while (true) {
    const low = index < a.length ? digits.indexOf(a[index]) : 0
    const high = b === undefined ? digits.length : index < b.length ? digits.indexOf(b[index]) : 0
    if (high - low > 1) return prefix + digits[Math.floor((low + high) / 2)]
    prefix += digits[low]
    if (low < high) b = undefined
    index++
    if (b !== undefined && index >= b.length) badArgs({ key: 'boards:errors.ordering.noSpaceBefore' })
  }
}
export function keyBetween(a = '', b?: string, actor = 'system:cate'): string {
  if ((a && !ORDER_PATTERN.test(a)) || (b !== undefined && (!ORDER_PATTERN.test(b) || a >= b))) badArgs({ key: 'boards:errors.ordering.invalidNeighbours' })
  const [baseA, suffixA] = a.split('#'); const [baseB, suffixB] = (b ?? '').split('#')
  let result: string
  let tokenExhausted = false
  if (a && baseA === baseB) {
    // Bounded suffix space is finite. Refuse exhausted intervals without rewriting neighbours.
    const middle = between(suffixA ?? '', suffixB, SUFFIX)
    tokenExhausted = 8 - middle.length < 3
    const token = actorOrderToken(actor)
    let suffix = (middle + token).slice(0, 8)
    if (suffix.length < 2) suffix += 'i'
    result = `${baseA}#${suffix}`
  } else {
    try {
      result = `${between(baseA, b === undefined ? undefined : baseB, DIGITS)}#${actorOrderToken(actor)}`
    } catch (error) {
      // Adjacent bases (A, A0) can still have room in the lower base's suffix.
      if (!baseA || !baseB.startsWith(baseA)) throw error
      const middle = between(suffixA ?? '', undefined, SUFFIX)
      tokenExhausted = 8 - middle.length < 3
      result = `${baseA}#${(middle + actorOrderToken(actor)).slice(0, 8)}`
    }
  }
  if (tokenExhausted || !ORDER_PATTERN.test(result) || result <= a || (b !== undefined && result >= b)) throw new OrderingExhaustedError()
  return result
}

/** Positions count visible items; hidden neighbours still bound the new keys. */
export function positionKeys(siblings: Array<{ id: string; order: string; hidden?: boolean }>, selected: string[], position: import('../../shared/boards').BoardPosition = 'bottom', actor = 'system:cate'): string[] {
  const excluded = new Set(selected)
  const remaining = siblings.filter(node => !excluded.has(node.id)).sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id))
  const visible = remaining.filter(node => !node.hidden)
  const index = position === 'top' ? 0 : position === 'bottom' ? visible.length : position - 1
  if (!Number.isSafeInteger(index) || index < 0 || index > visible.length) badArgs({ key: 'boards:errors.ordering.positionRange', params: { max: visible.length + 1 } })
  const next = visible[index]
  const physicalIndex = next ? remaining.findIndex(node => node.id === next.id) : remaining.length
  let previous = remaining[physicalIndex - 1]?.order
  const keys: string[] = []
  for (const _id of selected) { previous = keyBetween(previous, next?.order, actor); keys.push(previous) }
  return keys
}
export function validatePosition(value: unknown): void {
  if (value !== 'top' && value !== 'bottom' && !(typeof value === 'number' && Number.isSafeInteger(value) && value > 0)) badArgs('Position must be top, bottom, or a positive integer')
}
/** Validate selectors before attempting reference resolution or mutation. */
export function validateMoveSelection(args: Record<string, unknown>, singular: string, plural: string, destination: string): void {
  if ((args[singular] !== undefined) === (args[plural] !== undefined)) badArgs(`Supply exactly one of ${singular} or ${plural}`)
  const list = args[plural]
  if (list !== undefined && (!Array.isArray(list) || !list.length || list.some(ref => typeof ref !== 'string' || !ref.trim()))) badArgs(`${plural} must be a nonempty string array`)
  if (args[destination] === undefined && args.position === undefined && args.after === undefined) badArgs('Supply a destination or placement instruction')
}
