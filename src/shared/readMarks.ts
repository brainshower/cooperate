export type ReadMarks = Record<string, number>

/** Marks beyond the current stream cannot prove anything was read. */
export function firstUnreadIndex(marks: ReadMarks, id: string, count: number): number | null {
  const mark = marks[id]
  const first = mark === undefined || !Number.isSafeInteger(mark) || mark < 0 || mark >= count ? 0 : mark + 1
  return first < count ? first : null
}
