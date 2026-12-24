/** Phase 12.2 R5: a board or map description is one short line of purpose. */
export const DESCRIPTION_MAX = 500
/** Collapse whitespace to one line; an empty description means none. */
export function cleanDescription(value: string | undefined): string | undefined {
  const text = value?.replace(/\s+/g, ' ').trim()
  return text ? text : undefined
}
